const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const { generarXmlComprobante, fix2 } = require('./ubl21');
const { firmarXmlSunat } = require('./signer');

const SUNAT_ENDPOINTS = {
  beta: 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService',
  produccion: 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService',
};

function escSoap(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function construirSoapSendBill({ ruc, solUsuario, solClave, zipFileName, zipBase64 }) {
  const usuarioCompleto = `${ruc}${solUsuario}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:ser="http://service.sunat.gob.pe"
                  xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
  <soapenv:Header>
    <wsse:Security>
      <wsse:UsernameToken>
        <wsse:Username>${escSoap(usuarioCompleto)}</wsse:Username>
        <wsse:Password>${escSoap(solClave)}</wsse:Password>
      </wsse:UsernameToken>
    </wsse:Security>
  </soapenv:Header>
  <soapenv:Body>
    <ser:sendBill>
      <fileName>${escSoap(zipFileName)}</fileName>
      <contentFile>${zipBase64}</contentFile>
    </ser:sendBill>
  </soapenv:Body>
</soapenv:Envelope>`;
}

/**
 * Parsea la respuesta SOAP de SUNAT y extrae el CDR (Constancia de Recepción) si fue aceptado,
 * o el código/mensaje de error SOAP si SUNAT lo rechazó.
 */
async function parsearRespuestaSunat(soapXml, httpStatus = 200) {
  if (!soapXml || !soapXml.trim().startsWith('<') || /<html/i.test(soapXml.slice(0, 300))) {
    const snippet = String(soapXml || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
    return {
      ok: false,
      estado_sunat: 'ERROR',
      sunat_codigo: `HTTP_${httpStatus}`,
      sunat_descripcion: `SUNAT devolvió respuesta HTTP ${httpStatus}${snippet ? `: ${snippet}` : ''}`,
      sunat_notas: [],
      cdr_base64: null,
    };
  }
  const doc = new DOMParser().parseFromString(soapXml, 'text/xml');

  // 1. Verificar Fault SOAP (con o sin prefijo de namespace)
  const faultCodeNodes = doc.getElementsByTagNameNS('*', 'faultcode');
  const faultStringNodes = doc.getElementsByTagNameNS('*', 'faultstring');
  if (faultCodeNodes.length > 0 || faultStringNodes.length > 0) {
    const code = (faultCodeNodes[0]?.textContent || '').trim();
    const msg = (faultStringNodes[0]?.textContent || '').trim();
    const detailNodes = doc.getElementsByTagNameNS('*', 'message');
    const detail = (detailNodes[0]?.textContent || '').trim();
    return {
      ok: false,
      estado_sunat: 'RECHAZADO',
      sunat_codigo: code.replace(/^soap-env:Client\./i, ''),
      sunat_descripcion: detail || msg || 'Comprobante rechazado por SUNAT.',
      sunat_notas: [],
      cdr_base64: null,
    };
  }

  // 2. Extraer applicationResponse (ZIP Base64 del CDR)
  const appRespNodes = doc.getElementsByTagNameNS('*', 'applicationResponse');
  if (!appRespNodes.length || !appRespNodes[0].textContent) {
    return {
      ok: false,
      estado_sunat: 'ERROR',
      sunat_codigo: 'SIN_CDR',
      sunat_descripcion: 'SUNAT no devolvió un CDR reconocible.',
      sunat_notas: [],
      cdr_base64: null,
    };
  }

  const cdrZipBase64 = appRespNodes[0].textContent.replace(/\s+/g, '');
  const zip = await JSZip.loadAsync(Buffer.from(cdrZipBase64, 'base64'));
  const xmlEntryName = Object.keys(zip.files).find((f) => f.toLowerCase().endsWith('.xml'));
  if (!xmlEntryName) {
    return {
      ok: false,
      estado_sunat: 'ERROR',
      sunat_codigo: 'CDR_VACIO',
      sunat_descripcion: 'El archivo CDR devuelto por SUNAT no contiene XML.',
      sunat_notas: [],
      cdr_base64: cdrZipBase64,
    };
  }

  const cdrXml = await zip.files[xmlEntryName].async('string');
  const cdrDoc = new DOMParser().parseFromString(cdrXml, 'text/xml');

  const getTag = (localName) => {
    const byNs = cdrDoc.getElementsByTagNameNS('*', localName);
    if (byNs && byNs.length > 0) return (byNs[0].textContent || '').trim();
    return '';
  };

  const respCode = getTag('ResponseCode') || '0';
  const desc = getTag('Description') || 'Comprobante aceptado por SUNAT.';
  const noteNodes = cdrDoc.getElementsByTagNameNS('*', 'Note');
  const notas = [];
  for (let i = 0; i < noteNodes.length; i++) {
    const txt = (noteNodes[i].textContent || '').trim();
    if (txt) notas.push(txt);
  }

  const aceptado = respCode === '0';
  return {
    ok: aceptado,
    estado_sunat: aceptado ? (notas.length > 0 ? 'ACEPTADO_OBS' : 'ACEPTADO') : 'RECHAZADO',
    sunat_codigo: respCode,
    sunat_descripcion: desc,
    sunat_notas: notas,
    cdr_base64: cdrZipBase64,
    cdr_xml: cdrXml,
  };
}

/**
 * Construye el texto oficial del Código QR según normativa SUNAT.
 * Formato: RUC|TIPO|SERIE|CORRELATIVO|IGV|TOTAL|FECHA|TIPO_DOC_CLI|NUM_DOC_CLI|HASH|
 */
function construirTextoQr({ ruc, tipo, serie, correlativo, igv, total, fecha, clienteTipoDoc, clienteNumDoc, hash }) {
  return [
    ruc,
    tipo,
    serie,
    String(correlativo).padStart(8, '0'),
    fix2(igv),
    fix2(total),
    fecha,
    clienteTipoDoc || '0',
    clienteNumDoc || '-',
    hash || '',
    '',
  ].join('|');
}

/**
 * Flujo completo: UBL 2.1 -> Firma Digital XML-DSig -> ZIP -> SOAP sendBill -> CDR SUNAT.
 */
async function emitirComprobanteSunat(payload) {
  const ambiente = String(payload.ambiente || 'beta').toLowerCase() === 'produccion'
    ? 'produccion'
    : 'beta';

  const emisor = {
    ruc: String(payload.emisor?.ruc || (ambiente === 'beta' ? '20000000001' : '')).trim(),
    razon_social: String(payload.emisor?.razon_social || 'EMPRESA EMISORA S.A.C.').trim(),
    nombre_comercial: String(payload.emisor?.nombre_comercial || payload.emisor?.razon_social || 'EMPRESA EMISORA').trim(),
    direccion: String(payload.emisor?.direccion || 'LIMA, PERU').trim(),
    ubigeo: String(payload.emisor?.ubigeo || '150101').trim(),
    departamento: String(payload.emisor?.departamento || 'LIMA').trim(),
    provincia: String(payload.emisor?.provincia || 'LIMA').trim(),
    distrito: String(payload.emisor?.distrito || 'LIMA').trim(),
  };

  if (!emisor.ruc || emisor.ruc.length !== 11) {
    throw new Error('El RUC del emisor debe tener exactamente 11 dígitos.');
  }

  const solUsuario = String(
    payload.credenciales?.sol_usuario || (ambiente === 'beta' ? 'MODDATOS' : '')
  ).trim();
  const solClave = String(
    payload.credenciales?.sol_clave || (ambiente === 'beta' ? 'moddatos' : '')
  ).trim();

  if (!solUsuario || !solClave) {
    throw new Error('Faltan el Usuario SOL Secundario y la Clave SOL Secundaria.');
  }

  // 1. Generar XML UBL 2.1
  const docGenerado = generarXmlComprobante({ ...payload, emisor });

  // 2. Firmar digitalmente con X.509 (.pfx/.p12 o cert Beta)
  const { signedXml, hash } = firmarXmlSunat(docGenerado.xml, {
    pfxBase64: payload.credenciales?.certificado_pfx_base64,
    pfxPassword: payload.credenciales?.certificado_clave,
    certPem: payload.credenciales?.certificado_pem,
    keyPem: payload.credenciales?.clave_privada_pem,
    ambiente,
  });

  // 3. Empaquetar ZIP con el nombre estándar exigido por SUNAT: RUC-TIPO-SERIE-CORRELATIVO
  const baseFileName = `${emisor.ruc}-${docGenerado.tipo}-${docGenerado.numeroCompleto}`;
  const xmlFileName = `${baseFileName}.xml`;
  const zipFileName = `${baseFileName}.zip`;

  const zip = new JSZip();
  zip.file(xmlFileName, Buffer.from(signedXml, 'utf8'));
  const zipBase64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });

  // 4. Enviar por SOAP a SUNAT (Beta o Producción)
  const endpoint = SUNAT_ENDPOINTS[ambiente];
  const soapEnvelope = construirSoapSendBill({
    ruc: emisor.ruc,
    solUsuario,
    solClave,
    zipFileName,
    zipBase64,
  });

  let httpResp;
  let respBody = '';
  for (let intento = 1; intento <= 3; intento++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      httpResp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: 'urn:sendBill',
          Connection: 'close',
        },
        body: soapEnvelope,
        signal: controller.signal,
      });
      respBody = await httpResp.text();
    } finally {
      clearTimeout(timeout);
    }
    const esHtmlNginx = /<html/i.test(respBody.slice(0, 300));
    if (!esHtmlNginx && (httpResp.status < 500 || respBody.includes('applicationResponse') || respBody.includes('faultcode'))) {
      break;
    }
    await new Promise((r) => setTimeout(r, 900 * intento));
  }

  // 5. Parsear CDR o Fault SOAP
  const resultadoSunat = await parsearRespuestaSunat(respBody, httpResp?.status || 200);

  const clienteTipoDoc = payload.tipo_comprobante === '01'
    ? '6'
    : (payload.cliente?.tipo_doc || (String(payload.cliente?.num_doc || '').length === 8 ? '1' : '0'));
  const clienteNumDoc = payload.cliente?.num_doc || '-';

  const qrTexto = construirTextoQr({
    ruc: emisor.ruc,
    tipo: docGenerado.tipo,
    serie: docGenerado.serie,
    correlativo: docGenerado.correlativo,
    igv: docGenerado.calculo.totalIgv,
    total: docGenerado.calculo.totalVenta,
    fecha: docGenerado.fechaEmision,
    clienteTipoDoc,
    clienteNumDoc,
    hash,
  });

  return {
    ok: resultadoSunat.ok,
    ambiente,
    tipo_comprobante: docGenerado.tipo,
    serie: docGenerado.serie,
    correlativo: docGenerado.correlativo,
    numero_completo: docGenerado.numeroCompleto,
    fecha_emision: docGenerado.fechaEmision,
    moneda: docGenerado.calculo.moneda,
    tipo_igv: docGenerado.calculo.tipoIgv,
    op_gravada: docGenerado.calculo.opGravada,
    op_exonerada: docGenerado.calculo.opExonerada,
    igv: docGenerado.calculo.totalIgv,
    total: docGenerado.calculo.totalVenta,
    leyenda: docGenerado.calculo.leyenda,
    estado_sunat: resultadoSunat.estado_sunat,
    sunat_codigo: resultadoSunat.sunat_codigo,
    sunat_descripcion: resultadoSunat.sunat_descripcion,
    sunat_notas: resultadoSunat.sunat_notas,
    hash_cpe: hash,
    qr_texto: qrTexto,
    xml_filename: xmlFileName,
    xml_base64: Buffer.from(signedXml, 'utf8').toString('base64'),
    cdr_filename: `R-${baseFileName}.zip`,
    cdr_base64: resultadoSunat.cdr_base64,
  };
}

module.exports = {
  emitirComprobanteSunat,
  construirTextoQr,
  SUNAT_ENDPOINTS,
};
