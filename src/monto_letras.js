/**
 * Conversor de montos numéricos a letras en español (formato oficial SUNAT Leyenda 1000).
 * Ejemplo: 1250.50 -> "SON: MIL DOSCIENTOS CINCUENTA CON 50/100 SOLES"
 */

const UNIDADES = [
  '', 'UN', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE',
  'DIEZ', 'ONCE', 'DOCE', 'TRECE', 'CATORCE', 'QUINCE', 'DIECISEIS', 'DIECISIETE', 'DIECIOCHO', 'DIECINUEVE',
  'VEINTE', 'VEINTIUN', 'VEINTIDOS', 'VEINTITRES', 'VEINTICUATRO', 'VEINTICINCO', 'VEINTISEIS', 'VEINTISIETE', 'VEINTIOCHO', 'VEINTINUEVE',
];

const DECENAS = [
  '', '', '', 'TREINTA', 'CUARENTA', 'CINCUENTA', 'SESENTA', 'SETENTA', 'OCHENTA', 'NOVENTA',
];

const CENTENAS = [
  '', 'CIENTO', 'DOSCIENTOS', 'TRESCIENTOS', 'CUATROCIENTOS', 'QUINIENTOS',
  'SEISCIENTOS', 'SETECIENTOS', 'OCHOCIENTOS', 'NOVECIENTOS',
];

function convertirGrupo(n) {
  if (n === 0) return '';
  if (n === 100) return 'CIEN';
  const c = Math.floor(n / 100);
  const resto = n % 100;
  let salida = CENTENAS[c];
  if (resto > 0) {
    if (salida) salida += ' ';
    if (resto < 30) {
      salida += UNIDADES[resto];
    } else {
      const d = Math.floor(resto / 10);
      const u = resto % 10;
      salida += DECENAS[d];
      if (u > 0) salida += ' Y ' + UNIDADES[u];
    }
  }
  return salida;
}

function enteroALetras(num) {
  if (num === 0) return 'CERO';
  const millones = Math.floor(num / 1000000);
  const miles = Math.floor((num % 1000000) / 1000);
  const unidades = num % 1000;
  const partes = [];

  if (millones > 0) {
    partes.push(millones === 1 ? 'UN MILLON' : `${convertirGrupo(millones)} MILLONES`);
  }
  if (miles > 0) {
    partes.push(miles === 1 ? 'MIL' : `${convertirGrupo(miles)} MIL`);
  }
  if (unidades > 0) {
    partes.push(convertirGrupo(unidades));
  }
  return partes.join(' ').trim();
}

function montoALetras(monto, moneda = 'PEN') {
  const valor = Math.abs(Number(monto) || 0);
  const entero = Math.floor(valor);
  const decimales = Math.round((valor - entero) * 100);
  const decStr = String(decimales).padStart(2, '0');
  const nombreMoneda = moneda === 'USD' ? 'DOLARES AMERICANOS' : 'SOLES';
  return `SON: ${enteroALetras(entero)} CON ${decStr}/100 ${nombreMoneda}`;
}

module.exports = { montoALetras };
