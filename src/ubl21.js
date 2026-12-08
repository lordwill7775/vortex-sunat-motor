const { montoALetras } = require('./monto_letras');

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fix2(n) {
  return (Math.round((Number(n) + Number.EPSILON) * 100) / 100).toFixed(2);
}

function fechaPeruHoy() {
  const now = new Date();
  const peruMs = now.getTime() - 5 * 60 * 60 * 1000;
  const d = new Date(peruMs);
  return d.toISOString().slice(0, 10);
}

function horaPeruAhora() {
  const now = new Date();
  const peruMs = now.getTime() - 5 * 60 * 60 * 1000;
  const d = new Date(peruMs);
  return d.toISOString().slice(11, 19);
}

/**
 * Calcula los totales e ítems con precisión exacta de 2 decimales para SUNAT UBL 2.1.
 * Los precios en POS ingresan con IGV incluido (precio_unitario_con_igv).
 */
function calcularComprobante(payload) {
  const tipoIgv = (payload.tipo_igv || 'gravado').toLowerCase() === 'exonerado'
    ? 'exonerado'
    : 'gravado';
  const porcentajeIgv = tipoIgv === 'exonerado'
    ? 0
    : Number(payload.porcentaje_igv ?? 18);
  const factorIgv = 1 + porcentajeIgv / 100;

  const rawItems = Array.isArray(payload.items) && payload.items.length > 0
    ? payload.items
    : [{
        codigo: payload.item_codigo || 'PROD001',
        descripcion: payload.item_descripcion || 'EQUIPO CELULAR',
        unidad: payload.item_unidad || 'NIU',
        cantidad: Number(payload.item_cantidad || 1),
        precio_unitario: Number(payload.total || 0),
      }];

  let opGravada = 0;
  let opExonerada = 0;
  let totalIgv = 0;
  let totalVenta = 0;

  const itemsCalculados = rawItems.map((it, idx) => {
    const cantidad = Number(it.cantidad || 1);
    const precioConIgv = Number(it.precio_unitario ?? it.total ?? 0);
    const importeLinea = Number(fix2(cantidad * precioConIgv));

    let valorVentaLinea;
    let igvLinea;
    let valorUnitario;
    let tipoAfectacion;
    let taxSchemeId;
    let taxSchemeName;
    let taxSchemeCode;
    let taxCategoryId;

    if (tipoIgv === 'exonerado') {
      valorVentaLinea = importeLinea;
      igvLinea = 0;
      valorUnitario = Number((valorVentaLinea / cantidad).toFixed(6));
      tipoAfectacion = '20'; // Exonerado - Operación Onerosa
      taxSchemeId = '9997';
      taxSchemeName = 'EXO';
      taxSchemeCode = 'VAT';
      taxCategoryId = 'E';
      opExonerada += valorVentaLinea;
    } else {
      valorVentaLinea = Number(fix2(importeLinea / factorIgv));
      igvLinea = Number(fix2(importeLinea - valorVentaLinea));
      valorUnitario = Number((valorVentaLinea / cantidad).toFixed(6));
      tipoAfectacion = '10'; // Gravado - Operación Onerosa
      taxSchemeId = '1000';
      taxSchemeName = 'IGV';
      taxSchemeCode = 'VAT';
      taxCategoryId = 'S';
      opGravada += valorVentaLinea;
      totalIgv += igvLinea;
    }

    totalVenta += importeLinea;

    return {
      orden: idx + 1,
      codigo: String(it.codigo || `ITEM${idx + 1}`).slice(0, 30),
      descripcion: String(it.descripcion || 'PRODUCTO').trim().slice(0, 250),
      unidad: String(it.unidad || 'NIU'),
      cantidad,
      precioConIgv: Number(fix2(precioConIgv)),
      valorUnitario,
      valorVentaLinea: Number(fix2(valorVentaLinea)),
      igvLinea: Number(fix2(igvLinea)),
      importeLinea: Number(fix2(importeLinea)),
      tipoAfectacion,
      porcentajeIgv,
      taxSchemeId,
      taxSchemeName,
      taxSchemeCode,
      taxCategoryId,
    };
  });

  opGravada = Number(fix2(opGravada));
  opExonerada = Number(fix2(opExonerada));
  totalIgv = Number(fix2(totalIgv));
  totalVenta = Number(fix2(totalVenta));

  const moneda = payload.moneda || 'PEN';
  const leyenda = montoALetras(totalVenta, moneda);

  return {
    tipoIgv,
    porcentajeIgv,
    moneda,
    opGravada,
    opExonerada,
    totalIgv,
    totalVenta,
    leyenda,
    items: itemsCalculados,
  };
}

function buildSignatureBlock(emisor) {
  return `  <cac:Signature>
    <cbc:ID>IDSignVortex</cbc:ID>
    <cac:SignatoryParty>
      <cac:PartyIdentification>
        <cbc:ID>${escXml(emisor.ruc)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name><![CDATA[${emisor.razon_social}]]></cbc:Name>
      </cac:PartyName>
    </cac:SignatoryParty>
    <cac:DigitalSignatureAttachment>
      <cac:ExternalReference>
        <cbc:URI>#SignatureVortex</cbc:URI>
      </cac:ExternalReference>
    </cac:DigitalSignatureAttachment>
  </cac:Signature>`;
}

function buildSupplierBlock(emisor) {
  const ubigeo = String(emisor.ubigeo || '150101').padStart(6, '0');
  const direccion = emisor.direccion || 'PERU';
  const departamento = emisor.departamento || 'LIMA';
  const provincia = emisor.provincia || 'LIMA';
  const distrito = emisor.distrito || 'LIMA';
  const anexo = emisor.codigo_local || '0000';

  return `  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="6" schemeName="Documento de Identidad" schemeAgencyName="PE:SUNAT" schemeURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo06">${escXml(emisor.ruc)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name><![CDATA[${emisor.nombre_comercial || emisor.razon_social}]]></cbc:Name>
      </cac:PartyName>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${emisor.razon_social}]]></cbc:RegistrationName>
        <cac:RegistrationAddress>
          <cbc:ID schemeName="Ubigeos" schemeAgencyName="PE:INEI">${escXml(ubigeo)}</cbc:ID>
          <cbc:AddressTypeCode listAgencyName="PE:SUNAT" listName="Establecimientos anexos">${escXml(anexo)}</cbc:AddressTypeCode>
          <cbc:CitySubdivisionName>-</cbc:CitySubdivisionName>
          <cbc:CityName>${escXml(provincia)}</cbc:CityName>
          <cbc:CountrySubentity>${escXml(departamento)}</cbc:CountrySubentity>
          <cbc:District>${escXml(distrito)}</cbc:District>
          <cac:AddressLine>
            <cbc:Line><![CDATA[${direccion}]]></cbc:Line>
          </cac:AddressLine>
          <cac:Country>
            <cbc:IdentificationCode listID="ISO 3166-1" listAgencyName="United Nations Economic Commission for Europe" listName="Country">PE</cbc:IdentificationCode>
          </cac:Country>
        </cac:RegistrationAddress>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>`;
}

function buildCustomerBlock(cliente, tipoComprobante) {
  let tipoDoc = String(cliente.tipo_doc ?? '').trim();
  let numDoc = String(cliente.num_doc ?? '').trim();
  let nombre = String(cliente.nombre ?? '').trim();

  if (tipoComprobante === '01') {
    tipoDoc = '6';
    if (!numDoc || numDoc.length !== 11) {
      throw new Error('Para Factura Electrónica el cliente debe tener un RUC válido de 11 dígitos.');
    }
    if (!nombre) throw new Error('Para Factura Electrónica la Razón Social del cliente es obligatoria.');
  } else {
    // Boleta o NC de Boleta
    if (!numDoc || numDoc === '-' || numDoc === '00000000') {
      tipoDoc = tipoDoc || '0';
      numDoc = numDoc || '-';
      nombre = nombre || 'CLIENTES VARIOS';
    } else if (!tipoDoc) {
      tipoDoc = numDoc.length === 11 ? '6' : (numDoc.length === 8 ? '1' : '0');
    }
    if (!nombre) nombre = 'CLIENTES VARIOS';
  }

  return `  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="${escXml(tipoDoc)}" schemeName="Documento de Identidad" schemeAgencyName="PE:SUNAT" schemeURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo06">${escXml(numDoc)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${nombre}]]></cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>`;
}

function buildTaxTotalBlock(calc) {
  const subtotals = [];
  if (calc.opGravada > 0) {
    subtotals.push(`    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${calc.moneda}">${fix2(calc.opGravada)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${calc.moneda}">${fix2(calc.totalIgv)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID schemeID="UN/ECE 5305" schemeName="Tax Category Identifier" schemeAgencyName="United Nations Economic Commission for Europe">S</cbc:ID>
        <cac:TaxScheme>
          <cbc:ID schemeID="UN/ECE 5153" schemeAgencyID="6">1000</cbc:ID>
          <cbc:Name>IGV</cbc:Name>
          <cbc:TaxTypeCode>VAT</cbc:TaxTypeCode>
        </cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>`);
  }
  if (calc.opExonerada > 0) {
    subtotals.push(`    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${calc.moneda}">${fix2(calc.opExonerada)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${calc.moneda}">0.00</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID schemeID="UN/ECE 5305" schemeName="Tax Category Identifier" schemeAgencyName="United Nations Economic Commission for Europe">E</cbc:ID>
        <cac:TaxScheme>
          <cbc:ID schemeID="UN/ECE 5153" schemeAgencyID="6">9997</cbc:ID>
          <cbc:Name>EXO</cbc:Name>
          <cbc:TaxTypeCode>VAT</cbc:TaxTypeCode>
        </cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>`);
  }

  return `  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${calc.moneda}">${fix2(calc.totalIgv)}</cbc:TaxAmount>
${subtotals.join('\n')}
  </cac:TaxTotal>`;
}

function buildLineBlock(it, moneda, isCreditNote) {
  const tag = isCreditNote ? 'CreditNoteLine' : 'InvoiceLine';
  const qtyTag = isCreditNote ? 'CreditedQuantity' : 'InvoicedQuantity';

  return `  <cac:${tag}>
    <cbc:ID>${it.orden}</cbc:ID>
    <cbc:${qtyTag} unitCode="${escXml(it.unidad)}" unitCodeListID="UN/ECE rec 20" unitCodeListAgencyName="United Nations Economic Commission for Europe">${it.cantidad}</cbc:${qtyTag}>
    <cbc:LineExtensionAmount currencyID="${moneda}">${fix2(it.valorVentaLinea)}</cbc:LineExtensionAmount>
    <cac:PricingReference>
      <cac:AlternativeConditionPrice>
        <cbc:PriceAmount currencyID="${moneda}">${fix2(it.precioConIgv)}</cbc:PriceAmount>
        <cbc:PriceTypeCode listName="Tipo de Precio" listAgencyName="PE:SUNAT" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo16">01</cbc:PriceTypeCode>
      </cac:AlternativeConditionPrice>
    </cac:PricingReference>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="${moneda}">${fix2(it.igvLinea)}</cbc:TaxAmount>
      <cac:TaxSubtotal>
        <cbc:TaxableAmount currencyID="${moneda}">${fix2(it.valorVentaLinea)}</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="${moneda}">${fix2(it.igvLinea)}</cbc:TaxAmount>
        <cac:TaxCategory>
          <cbc:ID schemeID="UN/ECE 5305" schemeName="Tax Category Identifier" schemeAgencyName="United Nations Economic Commission for Europe">${it.taxCategoryId}</cbc:ID>
          <cbc:Percent>${fix2(it.porcentajeIgv)}</cbc:Percent>
          <cbc:TaxExemptionReasonCode listAgencyName="PE:SUNAT" listName="Afectacion del IGV" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo07">${it.tipoAfectacion}</cbc:TaxExemptionReasonCode>
          <cac:TaxScheme>
            <cbc:ID schemeID="UN/ECE 5153" schemeName="Codigo de tributos" schemeAgencyName="PE:SUNAT">${it.taxSchemeId}</cbc:ID>
            <cbc:Name>${it.taxSchemeName}</cbc:Name>
            <cbc:TaxTypeCode>${it.taxSchemeCode}</cbc:TaxTypeCode>
          </cac:TaxScheme>
        </cac:TaxCategory>
      </cac:TaxSubtotal>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Description><![CDATA[${it.descripcion}]]></cbc:Description>
      <cac:SellersItemIdentification>
        <cbc:ID>${escXml(it.codigo)}</cbc:ID>
      </cac:SellersItemIdentification>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="${moneda}">${it.valorUnitario}</cbc:PriceAmount>
    </cac:Price>
  </cac:${tag}>`;
}

/**
 * Construye el XML UBL 2.1 para Factura ('01') o Boleta ('03').
 */
function generarXmlInvoice(payload) {
  const tipo = String(payload.tipo_comprobante || '03');
  const serie = String(payload.serie || (tipo === '01' ? 'F001' : 'B001')).toUpperCase();
  const correlativo = Number(payload.correlativo || 1);
  const numeroCompleto = `${serie}-${String(correlativo).padStart(8, '0')}`;
  const fechaEmision = payload.fecha_emision || fechaPeruHoy();
  const horaEmision = payload.hora_emision || horaPeruAhora();
  const emisor = payload.emisor;
  const cliente = payload.cliente || {};
  const calc = calcularComprobante(payload);

  // Forma de pago (obligatoria en Factura '01' según RS 193-2020/SUNAT)
  let paymentTermsXml = '';
  if (tipo === '01') {
    const esCredito = String(payload.forma_pago || 'Contado').toLowerCase() === 'credito';
    if (esCredito) {
      const montoCredito = Number(payload.monto_credito ?? calc.totalVenta);
      const fechaVenc = payload.fecha_vencimiento_cuota || (() => {
        const d = new Date(fechaEmision + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() + 30);
        return d.toISOString().slice(0, 10);
      })();
      paymentTermsXml = `  <cac:PaymentTerms>
    <cbc:ID>FormaPago</cbc:ID>
    <cbc:PaymentMeansID>Credito</cbc:PaymentMeansID>
    <cbc:Amount currencyID="${calc.moneda}">${fix2(montoCredito)}</cbc:Amount>
  </cac:PaymentTerms>
  <cac:PaymentTerms>
    <cbc:ID>FormaPago</cbc:ID>
    <cbc:PaymentMeansID>Cuota001</cbc:PaymentMeansID>
    <cbc:Amount currencyID="${calc.moneda}">${fix2(montoCredito)}</cbc:Amount>
    <cbc:PaymentDueDate>${escXml(fechaVenc)}</cbc:PaymentDueDate>
  </cac:PaymentTerms>\n`;
    } else {
      paymentTermsXml = `  <cac:PaymentTerms>
    <cbc:ID>FormaPago</cbc:ID>
    <cbc:PaymentMeansID>Contado</cbc:PaymentMeansID>
  </cac:PaymentTerms>\n`;
    }
  }

  const linesXml = calc.items.map((it) => buildLineBlock(it, calc.moneda, false)).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
         xmlns:ds="http://www.w3.org/2000/09/xmldsig#"
         xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <ext:UBLExtensions>
    <ext:UBLExtension>
      <ext:ExtensionContent></ext:ExtensionContent>
    </ext:UBLExtension>
  </ext:UBLExtensions>
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID schemeAgencyName="PE:SUNAT">2.0</cbc:CustomizationID>
  <cbc:ID>${escXml(numeroCompleto)}</cbc:ID>
  <cbc:IssueDate>${escXml(fechaEmision)}</cbc:IssueDate>
  <cbc:IssueTime>${escXml(horaEmision)}</cbc:IssueTime>
  <cbc:InvoiceTypeCode listAgencyName="PE:SUNAT" listName="Tipo de Documento" listURI="urn:pe:gob:sunat:cpe:see:gem:catalogos:catalogo01" listID="0101" name="Tipo de Operacion">${escXml(tipo)}</cbc:InvoiceTypeCode>
  <cbc:Note languageLocaleID="1000"><![CDATA[${calc.leyenda}]]></cbc:Note>
  <cbc:DocumentCurrencyCode listID="ISO 4217 Alpha" listName="Currency" listAgencyName="United Nations Economic Commission for Europe">${calc.moneda}</cbc:DocumentCurrencyCode>
${buildSignatureBlock(emisor)}
${buildSupplierBlock(emisor)}
${buildCustomerBlock(cliente, tipo)}
${paymentTermsXml}${buildTaxTotalBlock(calc)}
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${calc.moneda}">${fix2(calc.opGravada + calc.opExonerada)}</cbc:LineExtensionAmount>
    <cbc:TaxInclusiveAmount currencyID="${calc.moneda}">${fix2(calc.totalVenta)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${calc.moneda}">${fix2(calc.totalVenta)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${linesXml}
</Invoice>`;

  return {
    xml,
    tipo,
    serie,
    correlativo,
    numeroCompleto,
    fechaEmision,
    calculo: calc,
  };
}

/**
 * Construye el XML UBL 2.1 para Nota de Crédito Electrónica ('07').
 */
function generarXmlCreditNote(payload) {
  const tipo = '07';
  const docRefTipo = String(payload.doc_ref_tipo || '03'); // '01' Factura o '03' Boleta
  const docRefNumero = String(payload.doc_ref_numero || '').toUpperCase().trim();
  if (!docRefNumero) {
    throw new Error('Para Nota de Crédito se requiere el número del comprobante afectado (ej. F001-00000001).');
  }
  const serie = String(payload.serie || (docRefTipo === '01' ? 'FC01' : 'BC01')).toUpperCase();
  const correlativo = Number(payload.correlativo || 1);
  const numeroCompleto = `${serie}-${String(correlativo).padStart(8, '0')}`;
  const fechaEmision = payload.fecha_emision || fechaPeruHoy();
  const horaEmision = payload.hora_emision || horaPeruAhora();
  const motivoCodigo = String(payload.motivo_nc_codigo || '01'); // 01: Anulación de la operación, 06: Devolución total
  const motivoDesc = String(payload.motivo_nc_descripcion || 'ANULACION DE LA OPERACION').trim();
  const emisor = payload.emisor;
  const cliente = payload.cliente || {};
  const calc = calcularComprobante(payload);

  const linesXml = calc.items.map((it) => buildLineBlock(it, calc.moneda, true)).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"
            xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
            xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
            xmlns:ds="http://www.w3.org/2000/09/xmldsig#"
            xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <ext:UBLExtensions>
    <ext:UBLExtension>
      <ext:ExtensionContent></ext:ExtensionContent>
    </ext:UBLExtension>
  </ext:UBLExtensions>
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>2.0</cbc:CustomizationID>
  <cbc:ID>${escXml(numeroCompleto)}</cbc:ID>
  <cbc:IssueDate>${escXml(fechaEmision)}</cbc:IssueDate>
  <cbc:IssueTime>${escXml(horaEmision)}</cbc:IssueTime>
  <cbc:Note languageLocaleID="1000"><![CDATA[${calc.leyenda}]]></cbc:Note>
  <cbc:DocumentCurrencyCode>${calc.moneda}</cbc:DocumentCurrencyCode>
  <cac:DiscrepancyResponse>
    <cbc:ReferenceID>${escXml(docRefNumero)}</cbc:ReferenceID>
    <cbc:ResponseCode>${escXml(motivoCodigo)}</cbc:ResponseCode>
    <cbc:Description><![CDATA[${motivoDesc}]]></cbc:Description>
  </cac:DiscrepancyResponse>
  <cac:BillingReference>
    <cac:InvoiceDocumentReference>
      <cbc:ID>${escXml(docRefNumero)}</cbc:ID>
      <cbc:DocumentTypeCode>${escXml(docRefTipo)}</cbc:DocumentTypeCode>
    </cac:InvoiceDocumentReference>
  </cac:BillingReference>
${buildSignatureBlock(emisor)}
${buildSupplierBlock(emisor)}
${buildCustomerBlock(cliente, docRefTipo)}
${buildTaxTotalBlock(calc)}
  <cac:LegalMonetaryTotal>
    <cbc:PayableAmount currencyID="${calc.moneda}">${fix2(calc.totalVenta)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${linesXml}
</CreditNote>`;

  return {
    xml,
    tipo,
    serie,
    correlativo,
    numeroCompleto,
    fechaEmision,
    calculo: calc,
  };
}

function generarXmlComprobante(payload) {
  const tipo = String(payload.tipo_comprobante || '03');
  if (tipo === '07') {
    return generarXmlCreditNote(payload);
  }
  return generarXmlInvoice(payload);
}

module.exports = {
  calcularComprobante,
  generarXmlComprobante,
  fechaPeruHoy,
  fix2,
};
