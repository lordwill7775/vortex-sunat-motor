const express = require('express');
const cors = require('cors');
const { emitirComprobanteSunat, SUNAT_ENDPOINTS } = require('./sunat_client');
const { extraerCredencialesCertificado } = require('./signer');
const {
  supabaseConfigurado,
  verificarUsuarioSupabase,
  obtenerConfigSunatEmpresa,
  reservarCorrelativo,
  guardarComprobanteEnBd,
} = require('./supabase_bridge');

const app = express();
const PORT = Number(process.env.PORT || 3100);
const MOTOR_API_KEY = (process.env.MOTOR_API_KEY || '').trim();

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '10mb' }));

function validarApiKey(req, res, next) {
  if (!MOTOR_API_KEY) return next();
  const key = (req.headers['x-vortex-key'] || '').toString().trim();
  if (key !== MOTOR_API_KEY) {
    return res.status(401).json({ ok: false, error: 'API Key del Motor SUNAT inválida.' });
  }
  return next();
}

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    servicio: 'Vortex POS — Motor Directo SUNAT (UBL 2.1)',
    version: '1.0.0',
    supabase_server_mode: supabaseConfigurado(),
    endpoints: SUNAT_ENDPOINTS,
    timestamp: new Date().toISOString(),
  });
});

/**
 * Prueba que el motor esté vivo, valida el certificado .pfx si fue enviado,
 * y confirma conectividad con el servidor SOAP de SUNAT.
 */
app.post('/api/probar-conexion', validarApiKey, async (req, res) => {
  try {
    const ambiente = String(req.body?.ambiente || 'beta').toLowerCase() === 'produccion'
      ? 'produccion'
      : 'beta';

    let certificadoValido = true;
    let detalleCert = 'Certificado de pruebas Beta automático listo.';

    if (req.body?.certificado_pfx_base64) {
      extraerCredencialesCertificado({
        pfxBase64: req.body.certificado_pfx_base64,
        pfxPassword: req.body.certificado_clave || '',
        ambiente,
      });
      detalleCert = 'Certificado digital (.pfx/.p12) leído y validado correctamente.';
    } else if (ambiente === 'produccion') {
      certificadoValido = false;
      detalleCert = 'Falta subir el Certificado Digital (.pfx/.p12) para Producción.';
    }

    // Verificar conectividad HTTP con el endpoint WSDL de SUNAT
    const wsdlUrl = `${SUNAT_ENDPOINTS[ambiente]}?wsdl`;
    const r = await fetch(wsdlUrl, { method: 'GET' });
    const sunatAlcanzable = r.status >= 200 && r.status < 500;

    res.json({
      ok: sunatAlcanzable && certificadoValido,
      ambiente,
      sunat_alcanzable: sunatAlcanzable,
      sunat_http_status: r.status,
      certificado_valido: certificadoValido,
      mensaje: sunatAlcanzable
        ? `Conexión exitosa con SUNAT (${ambiente.toUpperCase()}). ${detalleCert}`
        : `No se pudo contactar a SUNAT (HTTP ${r.status}).`,
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

/**
 * Emisión directa de comprobantes (Factura '01', Boleta '03', Nota de Crédito '07').
 * - Si viene `empresa_id` + Bearer JWT y el motor tiene `SUPABASE_SERVICE_ROLE_KEY`,
 *   lee el Certificado y Clave SOL directo de Supabase (cero secretos en el navegador).
 * - También acepta emisión directa (especialmente útil para pruebas en SUNAT Beta).
 */
app.post('/api/emitir', validarApiKey, async (req, res) => {
  try {
    const body = req.body || {};
    let payloadFinal = { ...body };
    let persistirDesdeMotor = false;
    let usuarioId = null;

    if (body.usar_config_supabase && body.empresa_id && supabaseConfigurado()) {
      const authHeader = (req.headers.authorization || '').toString();
      const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const user = await verificarUsuarioSupabase(jwt);
      usuarioId = user.id;

      const cfg = await obtenerConfigSunatEmpresa(body.empresa_id);
      if (!cfg.activo) {
        return res.status(400).json({
          ok: false,
          error: 'La facturación electrónica está desactivada para esta empresa.',
        });
      }

      const tipo = String(body.tipo_comprobante || '03');
      const corr = await reservarCorrelativo(body.empresa_id, tipo, body.doc_ref_tipo || null);

      payloadFinal = {
        ...body,
        ambiente: cfg.ambiente || 'beta',
        tipo_igv: cfg.tipo_igv || 'gravado',
        porcentaje_igv: Number(cfg.porcentaje_igv ?? 18),
        serie: body.serie || corr.serie,
        correlativo: body.correlativo || corr.correlativo,
        emisor: {
          ruc: cfg.ruc_emisor,
          razon_social: cfg.razon_social,
          nombre_comercial: cfg.nombre_comercial || cfg.razon_social,
          direccion: cfg.direccion_fiscal || 'PERU',
          ubigeo: cfg.ubigeo || '150101',
          departamento: cfg.departamento || 'LIMA',
          provincia: cfg.provincia || 'LIMA',
          distrito: cfg.distrito || 'LIMA',
        },
        credenciales: {
          sol_usuario: cfg.sol_usuario,
          sol_clave: cfg.sol_clave,
          certificado_pfx_base64: cfg.certificado_pfx_base64,
          certificado_clave: cfg.certificado_clave,
        },
      };
      persistirDesdeMotor = true;
    }

    const resultado = await emitirComprobanteSunat(payloadFinal);

    if (persistirDesdeMotor && body.empresa_id) {
      try {
        await guardarComprobanteEnBd({
          empresa_id: body.empresa_id,
          sucursal_id: body.sucursal_id || null,
          venta_id: body.venta_id || null,
          venta_numero: body.venta_numero || null,
          tipo_comprobante: resultado.tipo_comprobante,
          serie: resultado.serie,
          correlativo: resultado.correlativo,
          numero_completo: resultado.numero_completo,
          ambiente: resultado.ambiente,
          fecha_emision: resultado.fecha_emision,
          moneda: resultado.moneda,
          cliente_tipo_doc: body.cliente?.tipo_doc || (resultado.tipo_comprobante === '01' ? '6' : '1'),
          cliente_num_doc: body.cliente?.num_doc || '-',
          cliente_nombre: body.cliente?.nombre || 'CLIENTES VARIOS',
          cliente_direccion: body.cliente?.direccion || '',
          tipo_igv: resultado.tipo_igv,
          op_gravada: resultado.op_gravada,
          op_exonerada: resultado.op_exonerada,
          igv: resultado.igv,
          total: resultado.total,
          forma_pago: body.forma_pago || 'Contado',
          doc_ref_tipo: body.doc_ref_tipo || null,
          doc_ref_numero: body.doc_ref_numero || null,
          motivo_nc_codigo: body.motivo_nc_codigo || null,
          motivo_nc_descripcion: body.motivo_nc_descripcion || null,
          estado_sunat: resultado.estado_sunat,
          sunat_codigo: resultado.sunat_codigo,
          sunat_descripcion: resultado.sunat_descripcion,
          sunat_notas: resultado.sunat_notas,
          hash_cpe: resultado.hash_cpe,
          qr_texto: resultado.qr_texto,
          xml_base64: resultado.xml_base64,
          cdr_base64: resultado.cdr_base64,
          emitido_por: usuarioId,
        });
      } catch (dbErr) {
        resultado.advertencia_bd = dbErr.message;
      }
    }

    res.status(resultado.ok ? 200 : 422).json(resultado);
  } catch (err) {
    res.status(400).json({
      ok: false,
      estado_sunat: 'ERROR',
      error: err.message || 'Error inesperado al emitir comprobante.',
    });
  }
});

/**
 * Consulta opcional de DNI / RUC (usando apis.net.pe si se configura APIS_NET_PE_TOKEN).
 */
app.get('/api/consulta/:tipo/:numero', validarApiKey, async (req, res) => {
  try {
    const tipo = String(req.params.tipo || '').toLowerCase();
    const numero = String(req.params.numero || '').replace(/\D/g, '');
    const token = (process.env.APIS_NET_PE_TOKEN || '').trim();

    if (tipo === 'ruc' && numero.length !== 11) {
      return res.status(400).json({ ok: false, error: 'El RUC debe tener 11 dígitos.' });
    }
    if (tipo === 'dni' && numero.length !== 8) {
      return res.status(400).json({ ok: false, error: 'El DNI debe tener 8 dígitos.' });
    }

    const endpoint = tipo === 'ruc'
      ? `https://api.apis.net.pe/v2/sunat/ruc?numero=${numero}`
      : `https://api.apis.net.pe/v2/reniec/dni?numero=${numero}`;

    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const r = await fetch(endpoint, { headers });
    if (!r.ok) {
      return res.status(r.status).json({
        ok: false,
        error: 'Consulta automática no disponible. Ingresa los datos manualmente.',
      });
    }
    const data = await r.json();
    const nombre = tipo === 'ruc'
      ? (data.razonSocial || data.nombre || '')
      : (`${data.nombres || ''} ${data.apellidoPaterno || ''} ${data.apellidoMaterno || ''}`).trim();

    res.json({
      ok: true,
      tipo,
      numero,
      nombre,
      direccion: data.direccion || '',
      estado: data.estado || '',
      condicion: data.condicion || '',
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`⚡ Vortex Motor Directo SUNAT escuchando en http://localhost:${PORT}`);
  console.log(`   Modo Supabase Server: ${supabaseConfigurado() ? 'ACTIVO' : 'BETA/STATELESS'}`);
});
