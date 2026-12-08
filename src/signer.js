const forge = require('node-forge');
const { SignedXml } = require('xml-crypto');
const { DOMParser } = require('@xmldom/xmldom');

let cachedBetaCert = null;

/**
 * Genera (y cachea en memoria) un certificado X.509 RSA-2048 autofirmado
 * válido para pruebas en el servidor oficial SUNAT Beta.
 */
function obtenerCertificadoBeta() {
  if (cachedBetaCert) return cachedBetaCert;

  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date();
  cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 2);

  const attrs = [
    { name: 'commonName', value: 'VORTEX POS BETA TEST' },
    { name: 'countryName', value: 'PE' },
    { shortName: 'ST', value: 'LIMA' },
    { name: 'localityName', value: 'LIMA' },
    { name: 'organizationName', value: 'VORTEX POS PERU' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  cachedBetaCert = {
    privateKeyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certificatePem: forge.pki.certificateToPem(cert),
  };
  return cachedBetaCert;
}

/**
 * Extrae clave privada PEM y certificado X.509 PEM desde un archivo .pfx/.p12 en Base64
 * o directamente desde PEM.
 */
function extraerCredencialesCertificado({ pfxBase64, pfxPassword = '', certPem, keyPem, ambiente = 'beta' }) {
  if (certPem && keyPem) {
    return { privateKeyPem: keyPem, certificatePem: certPem };
  }

  if (pfxBase64 && String(pfxBase64).trim().length > 20) {
    const cleanB64 = String(pfxBase64)
      .replace(/^data:[^;]+;base64,/, '')
      .replace(/\s+/g, '');
    const p12Der = forge.util.decode64(cleanB64);
    const p12Asn1 = forge.asn1.fromDer(p12Der);
    const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, String(pfxPassword || ''));

    // Buscar clave privada
    const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]
      || p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]
      || [];
    const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];

    if (!keyBags.length || !keyBags[0].key) {
      throw new Error('No se pudo extraer la clave privada del certificado .pfx/.p12. Verifica la contraseña.');
    }
    if (!certBags.length || !certBags[0].cert) {
      throw new Error('No se pudo extraer el certificado X.509 del archivo .pfx/.p12.');
    }

    return {
      privateKeyPem: forge.pki.privateKeyToPem(keyBags[0].key),
      certificatePem: forge.pki.certificateToPem(certBags[0].cert),
    };
  }

  if (ambiente === 'beta') {
    return obtenerCertificadoBeta();
  }

  throw new Error('Para emitir en SUNAT Producción es obligatorio cargar el Certificado Digital (.pfx / .p12) y su contraseña.');
}

function limpiarCertBase64(certPem) {
  return certPem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\r?\n|\s+/g, '');
}

/**
 * Firma un documento XML UBL 2.1 según las especificaciones XML-DSig de SUNAT
 * dentro de <ext:ExtensionContent> con prefijo ds:.
 */
function firmarXmlSunat(xmlSinFirma, certOptions = {}) {
  const { privateKeyPem, certificatePem } = extraerCredencialesCertificado(certOptions);
  const certBase64 = limpiarCertBase64(certificatePem);

  const sig = new SignedXml({
    privateKey: privateKeyPem,
    publicCert: certificatePem,
    signatureAlgorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    canonicalizationAlgorithm: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    getKeyInfoContent: () =>
      `<ds:X509Data><ds:X509Certificate>${certBase64}</ds:X509Certificate></ds:X509Data>`,
  });

  sig.addReference({
    xpath: '/*',
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    ],
    digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1',
    isEmptyUri: true,
  });

  sig.computeSignature(xmlSinFirma, {
    prefix: 'ds',
    attrs: { Id: 'SignatureVortex' },
    location: {
      reference: "//*[local-name(.)='ExtensionContent']",
      action: 'append',
    },
  });

  const signedXml = sig.getSignedXml();

  // Extraer DigestValue (Hash CPE) para el código QR y representación impresa
  let hash = '';
  try {
    const doc = new DOMParser().parseFromString(signedXml, 'text/xml');
    const digestNodes = doc.getElementsByTagNameNS('http://www.w3.org/2000/09/xmldsig#', 'DigestValue');
    if (digestNodes && digestNodes.length > 0) {
      hash = (digestNodes[0].textContent || '').trim();
    }
  } catch (_) {}

  return { signedXml, hash };
}

module.exports = {
  firmarXmlSunat,
  extraerCredencialesCertificado,
  obtenerCertificadoBeta,
};
