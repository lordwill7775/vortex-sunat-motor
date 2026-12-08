/**
 * Puente seguro opcional con Supabase (cuando SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY
 * están configurados como variables de entorno en Render/Railway/VPS).
 * Permite leer el Certificado Digital (.pfx) y la Clave SOL directamente desde BD
 * sin exponerlos jamás al navegador del vendedor.
 */

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

function supabaseConfigurado() {
  return Boolean(SUPABASE_URL && SUPABASE_SERVICE_KEY);
}

async function supabaseFetch(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_) {}
  if (!res.ok) {
    throw new Error(json?.message || json?.error_description || text || `Supabase HTTP ${res.status}`);
  }
  return json;
}

async function verificarUsuarioSupabase(userJwt) {
  if (!userJwt) throw new Error('Falta token de autorización Supabase.');
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${userJwt}`,
    },
  });
  if (!res.ok) throw new Error('Sesión de usuario inválida o expirada.');
  return await res.json();
}

async function obtenerConfigSunatEmpresa(empresaId) {
  const rows = await supabaseFetch(
    `/rest/v1/empresa_sunat_config?empresa_id=eq.${encodeURIComponent(empresaId)}&limit=1`
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('La empresa aún no tiene configuración SUNAT guardada.');
  }
  return rows[0];
}

async function reservarCorrelativo(empresaId, tipoComprobante, docRefTipo = null) {
  return await supabaseFetch('/rest/v1/rpc/reservar_correlativo_sunat', {
    method: 'POST',
    body: JSON.stringify({
      p_empresa_id: empresaId,
      p_tipo_comprobante: tipoComprobante,
      p_doc_ref_tipo: docRefTipo,
    }),
  });
}

async function guardarComprobanteEnBd(registro) {
  return await supabaseFetch('/rest/v1/comprobantes_electronicos', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(registro),
  });
}

module.exports = {
  supabaseConfigurado,
  verificarUsuarioSupabase,
  obtenerConfigSunatEmpresa,
  reservarCorrelativo,
  guardarComprobanteEnBd,
};
