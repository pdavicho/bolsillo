/**
 * Bolsillo · sincronización con Google Sheets
 * Pega este archivo en Extensiones > Apps Script de tu hoja, ejecuta setup() una vez
 * y luego implementa como "App web". Detalles en el README.
 */
const HOJA_MOV = 'Movimientos';
const HOJA_PRES = 'Presupuestos';
const HOJA_RES = 'Resumen';
const HOJA_CONF = 'Config';
// Lo que la app guarda en la pestaña Config: la meta, y por mes el saldo inicial y si la meta ya se dio por cumplida
const CLAVE_CONFIG = /^(meta_ahorro|saldo_inicial_\d{4}-\d{2}|meta_cumplida_\d{4}-\d{2})$/;
const CABECERA = ['id', 'fecha', 'tipo', 'monto', 'categoria', 'descripcion', 'metodo',
  'comprobante_url', 'origen', 'creado', 'actualizado', 'borrado', 'persona', 'devuelto'];
// tipo: gasto, ingreso o prestamo (dinero que prestaste; persona = a quién, devuelto = fecha en que te lo devolvió)
const CARPETA_FOTOS = 'Bolsillo - Comprobantes';
const CARPETA_BANDEJA = 'Bolsillo - Bandeja'; // aquí Claude deja archivos CSV con movimientos nuevos

/** Ejecútalo una vez desde el editor: crea las pestañas y genera tu clave. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone('America/Guayaquil');

  const mov = ss.getSheetByName(HOJA_MOV) || ss.insertSheet(HOJA_MOV, 0);
  if (mov.getLastRow() === 0) {
    mov.getRange(1, 1, 1, CABECERA.length).setValues([CABECERA]).setFontWeight('bold');
    mov.setFrozenRows(1);
  }
  mov.getRange('B2:B').setNumberFormat('yyyy-mm-dd');
  mov.getRange('D2:D').setNumberFormat('#,##0.00');

  const pres = ss.getSheetByName(HOJA_PRES) || ss.insertSheet(HOJA_PRES);
  if (pres.getLastRow() === 0) {
    pres.getRange(1, 1, 1, 5).setValues([['categoria', 'tipo', 'emoji', 'presupuesto_mensual', 'archivada']]).setFontWeight('bold');
    pres.setFrozenRows(1);
  }

  asegurarConfig_(ss);
  actualizarResumen_();

  const hoja1 = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (hoja1 && hoja1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(hoja1);

  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('TOKEN');
  if (!token) { token = Utilities.getUuid().replace(/-/g, ''); props.setProperty('TOKEN', token); }
  Logger.log('Tu clave para la app es: ' + token);
  Logger.log('Cópiala en Bolsillo > Ajustes > Clave. No la pongas dentro de la hoja.');
}

/** Si alguna vez quieres cambiar la clave, ejecuta esta función y pon la nueva en la app. */
function nuevaClave() {
  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
  setup();
}

/** Cuando editas una fila a mano en la hoja, se marca como actualizada para que baje a la app. */
function onEdit(e) {
  const sh = e.range.getSheet();
  if (sh.getName() !== HOJA_MOV || e.range.getRow() < 2) return;
  const col = indices_(sh);
  for (let r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
    const fila = sh.getRange(r, 1, 1, sh.getLastColumn()).getValues()[0];
    if (fila.every((v) => v === '')) continue;
    if (!fila[col.id]) sh.getRange(r, col.id + 1).setValue(Utilities.getUuid());
    if (!fila[col.origen]) sh.getRange(r, col.origen + 1).setValue('hoja');
    if (!fila[col.creado]) sh.getRange(r, col.creado + 1).setValue(Date.now());
    sh.getRange(r, col.actualizado + 1).setValue(Date.now());
  }
}

function doGet() {
  return salida_({ ok: true, app: 'bolsillo' }); // no devuelve datos sin clave
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
    if (!token || req.token !== token) {
      return req.action === 'rapido' ? texto_('No se registró: la clave del atajo no coincide con la de Bolsillo.') : salida_({ ok: false, error: 'Clave incorrecta' });
    }
    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      if (req.action === 'sync') return salida_(sincronizar_(req));
      if (req.action === 'foto') return salida_(guardarFoto_(req));
      if (req.action === 'ping') return salida_({ ok: true });
      if (req.action === 'rapido') return texto_(registroRapido_(req));
      return salida_({ ok: false, error: 'Acción desconocida' });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return salida_({ ok: false, error: String(err && err.message || err) });
  }
}

/* ---------- lógica ---------- */

function sincronizar_(req) {
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const sh = ss.getSheetByName(HOJA_MOV);
  if (!sh) throw new Error('Falta la pestaña Movimientos: ejecuta setup() en Apps Script');
  try { importarBandeja_(); } catch (err) { Logger.log('Bandeja: ' + err); }
  const col = indices_(sh);
  const ancho = sh.getLastColumn();
  const datos = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, ancho).getValues() : [];
  const porId = {};
  const sucias = new Set();
  const ahora = Date.now();

  // Filas escritas a mano (o por Claude) sin id: se les asigna uno
  datos.forEach((fila, i) => {
    const vacia = fila.every((v) => v === '');
    if (vacia) return;
    if (!fila[col.id]) {
      fila[col.id] = Utilities.getUuid();
      if (!fila[col.origen]) fila[col.origen] = 'hoja';
      if (!fila[col.creado]) fila[col.creado] = ahora;
      fila[col.actualizado] = ahora;
      if (fila[col.borrado] === '') fila[col.borrado] = false;
      sucias.add(i);
    }
    porId[fila[col.id]] = i;
  });

  // Movimientos que llegan de la app
  const nuevas = [];
  (req.movimientos || []).forEach((m) => {
    const valores = filaDesde_(m, col, ancho, tz);
    if (m.id in porId) {
      const i = porId[m.id];
      const existente = Number(datos[i][col.actualizado]) || 0;
      if (Number(m.actualizado) >= existente) {
        // solo toca las columnas de Bolsillo; conserva columnas extra que hayas agregado
        CABECERA.forEach((n) => { datos[i][col[n]] = valores[col[n]]; });
        sucias.add(i);
      }
    } else {
      nuevas.push(valores);
      porId[m.id] = -1;
    }
  });

  sucias.forEach((i) => sh.getRange(i + 2, 1, 1, ancho).setValues([datos[i]]));
  if (nuevas.length) sh.getRange(sh.getLastRow() + 1, 1, nuevas.length, ancho).setValues(nuevas);

  if (req.categorias) guardarCategorias_(ss, req.categorias);
  if (req.config) guardarConfig_(ss, req.config);
  try { actualizarResumen_(); } catch (err) { Logger.log('Resumen: ' + err); }

  // Devuelve todo para que la app reciba lo que se añadió o cambió en la hoja
  const todo = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, ancho).getValues() : [];
  const movimientos = todo.filter((f) => f[col.id]).map((f) => ({
    id: String(f[col.id]),
    fecha: fechaTexto_(f[col.fecha], tz),
    tipo: tipo_(f[col.tipo]),
    monto: Number(f[col.monto]) || 0,
    categoria: String(f[col.categoria] || ''),
    descripcion: String(f[col.descripcion] || '').replace(/^'/, ''),
    metodo: String(f[col.metodo] || ''),
    comprobante_url: String(f[col.comprobante_url] || ''),
    origen: String(f[col.origen] || ''),
    creado: Number(f[col.creado]) || 0,
    actualizado: Number(f[col.actualizado]) || 0,
    borrado: f[col.borrado] === true || String(f[col.borrado]).toUpperCase() === 'TRUE',
    persona: String(f[col.persona] || '').replace(/^'/, ''),
    devuelto: fechaTexto_(f[col.devuelto], tz),
  }));
  return { ok: true, movimientos: movimientos, config: leerConfig_(ss), hora: ahora };
}

function guardarFoto_(req) {
  if (!req.data || !req.id) throw new Error('Foto incompleta');
  const props = PropertiesService.getScriptProperties();
  let carpeta;
  const idCarpeta = props.getProperty('FOLDER_ID');
  try { carpeta = idCarpeta ? DriveApp.getFolderById(idCarpeta) : null; } catch (e) { carpeta = null; }
  if (!carpeta) {
    carpeta = DriveApp.createFolder(CARPETA_FOTOS);
    props.setProperty('FOLDER_ID', carpeta.getId());
  }
  const nombre = (req.fecha || 'sin-fecha') + '_' + String(req.id).slice(0, 8) + '.jpg';
  const viejos = carpeta.getFilesByName(nombre);
  while (viejos.hasNext()) viejos.next().setTrashed(true); // si reemplazaste la foto
  const blob = Utilities.newBlob(Utilities.base64Decode(req.data), req.mime || 'image/jpeg', nombre);
  const url = carpeta.createFile(blob).getUrl();

  // Si la fila ya existe, deja el enlace puesto
  const sh = SpreadsheetApp.getActive().getSheetByName(HOJA_MOV);
  const col = indices_(sh);
  if (sh.getLastRow() > 1) {
    const ids = sh.getRange(2, col.id + 1, sh.getLastRow() - 1, 1).getValues();
    const i = ids.findIndex((r) => r[0] === req.id);
    if (i >= 0) sh.getRange(i + 2, col.comprobante_url + 1).setValue(url);
  }
  return { ok: true, url: url };
}

function guardarCategorias_(ss, cats) {
  const sh = ss.getSheetByName(HOJA_PRES) || ss.insertSheet(HOJA_PRES);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 5).clearContent();
  const filas = cats.map((c) => [seguro_(c.nombre), c.tipo, c.emoji || '', Number(c.presupuesto) || 0, !!c.archivada]);
  if (filas.length) sh.getRange(2, 1, filas.length, 5).setValues(filas);
}

/* ---------- meta de ahorro (pestaña Config) ---------- */

function asegurarConfig_(ss) {
  let sh = ss.getSheetByName(HOJA_CONF);
  if (!sh) sh = ss.insertSheet(HOJA_CONF);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, 2).setValues([['clave', 'valor']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function leerConfig_(ss) {
  const sh = ss.getSheetByName(HOJA_CONF);
  const cfg = {};
  if (!sh || sh.getLastRow() < 2) return cfg;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach((r) => {
    const k = String(r[0]).trim();
    if (!CLAVE_CONFIG.test(k) || r[1] === '') return;
    if (k.indexOf('meta_cumplida_') === 0) {
      cfg[k] = (r[1] === true || /^(true|verdadero|s[ií]|1)$/i.test(String(r[1]).trim())) ? 1 : 0;
      return;
    }
    const n = Number(String(r[1]).replace(',', '.'));
    if (isFinite(n) && (n >= 0 || k.indexOf('saldo_inicial_') === 0)) cfg[k] = n;
  });
  return cfg;
}

function guardarConfig_(ss, cfg) {
  const sh = asegurarConfig_(ss);
  const filas = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues() : [];
  Object.keys(cfg).forEach((k) => {
    if (!CLAVE_CONFIG.test(k)) return;
    const n = Number(cfg[k]);
    if (!isFinite(n)) return;
    if (k === 'meta_ahorro' && n < 0) return;
    const valor = k.indexOf('meta_cumplida_') === 0 ? n !== 0 : n;
    const i = filas.findIndex((r) => String(r[0]).trim() === k);
    if (i >= 0) sh.getRange(i + 2, 2).setValue(valor);
    else { sh.getRange(sh.getLastRow() + 1, 1, 1, 2).setValues([[k, valor]]); filas.push([k, valor]); }
  });
}

/* ---------- pestaña Resumen (la escribe el script, sin fórmulas) ---------- */

/** Totales por mes y por categoría, sin contar lo borrado. Se rehace en cada sincronización. */
function actualizarResumen_() {
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const mov = ss.getSheetByName(HOJA_MOV);
  const res = ss.getSheetByName(HOJA_RES) || ss.insertSheet(HOJA_RES);
  if (!mov) return;
  const col = indices_(mov);
  const datos = mov.getLastRow() > 1 ? mov.getRange(2, 1, mov.getLastRow() - 1, mov.getLastColumn()).getValues() : [];
  const cfg = leerConfig_(ss);
  const meta = cfg.meta_ahorro || 0;
  const meses = {}, cats = {}, deben = [];
  const mesDe = (m) => meses[m] || (meses[m] = { ingresos: 0, gastos: 0, prestado: 0, devuelto: 0 });
  datos.forEach((f) => {
    const b = f[col.borrado];
    if (b === true || String(b).toUpperCase() === 'TRUE') return;
    const fecha = fechaTexto_(f[col.fecha], tz);
    if (!fecha) return;
    const mes = fecha.slice(0, 7);
    const monto = Number(f[col.monto]) || 0;
    const tipo = tipo_(f[col.tipo]);
    if (tipo === 'prestamo') {
      // Un préstamo no es gasto: baja tu saldo el mes que prestas y lo sube el mes que te devuelven
      mesDe(mes).prestado += monto;
      const dev = fechaTexto_(f[col.devuelto], tz);
      if (dev) mesDe(dev.slice(0, 7)).devuelto += monto;
      else deben.push([fecha, String(f[col.persona] || 'Sin nombre').replace(/^'/, ''), monto, String(f[col.descripcion] || '').replace(/^'/, '')]);
      return;
    }
    const m = mesDe(mes);
    if (tipo === 'ingreso') m.ingresos += monto; else m.gastos += monto;
    const k = mes + '|' + tipo + '|' + String(f[col.categoria] || 'Otros').replace(/^'/, '');
    cats[k] = (cats[k] || 0) + monto;
  });
  const r2 = (n) => Math.round(n * 100) / 100;
  // Meses que solo tienen saldo inicial o meta cumplida también aparecen
  Object.keys(cfg).forEach((k) => {
    const m = k.match(/^(saldo_inicial|meta_cumplida)_(\d{4}-\d{2})$/);
    if (m) mesDe(m[2]);
  });
  const ANCHO = 10;
  const fila = (a) => a.concat(new Array(ANCHO - a.length).fill(''));
  const out = [fila(['Resumen de Bolsillo (lo rehace el script en cada sincronización, no lo edites)'])];
  const claves = Object.keys(meses).sort().reverse();
  if (!claves.length) out.push(fila(['Sin movimientos todavía']));
  else {
    out.push(fila([]));
    out.push(['Mes', 'Saldo inicial', 'Ingresos', 'Gastos', 'Prestado', 'Te devolvieron', 'Balance', 'Ahorro', 'Meta de ahorro', 'Falta para la meta']);
    claves.forEach((k) => {
      const m = meses[k], ahorro = m.ingresos - m.gastos, saldo = cfg['saldo_inicial_' + k] || 0;
      const cumplida = cfg['meta_cumplida_' + k] === 1;
      out.push([k, r2(saldo), r2(m.ingresos), r2(m.gastos), r2(m.prestado), r2(m.devuelto),
        r2(saldo + ahorro - m.prestado + m.devuelto), r2(ahorro), meta || '',
        cumplida ? 'cumplida' : (meta ? r2(Math.max(0, meta - ahorro)) : '')]);
    });
    if (deben.length) {
      out.push(fila([]));
      out.push(fila(['Me deben', 'Persona', 'Monto', 'Descripción']));
      deben.sort((a, b) => a[0].localeCompare(b[0])).forEach((d) => out.push(fila([d[0], seguro_(d[1]), r2(d[2]), seguro_(d[3])])));
      out.push(fila(['Total', '', r2(deben.reduce((a, d) => a + d[2], 0))]));
    }
    out.push(fila([]));
    out.push(fila(['Mes', 'Tipo', 'Categoría', 'Total']));
    Object.keys(cats).sort((a, b) => {
      const [ma, ta] = a.split('|'), [mb, tb] = b.split('|');
      return mb.localeCompare(ma) || ta.localeCompare(tb) || cats[b] - cats[a];
    }).forEach((k) => {
      const p = k.split('|');
      out.push(fila([p[0], p[1], seguro_(p.slice(2).join('|')), r2(cats[k])]));
    });
  }
  res.clear();
  res.getRange(1, 1, out.length, ANCHO).setValues(out);
  res.getRange(1, 1).setFontWeight('bold');
}

/* ---------- registro rápido (atajo del iPhone) ---------- */

/**
 * Recibe una frase como "7,50 almuerzo deuna" o "ayer 24 gasolina tarjeta" y la guarda en Movimientos.
 * Opcional: foto (JPEG en base64) del comprobante. Devuelve una frase para mostrar en el iPhone.
 */
function registroRapido_(req) {
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const sh = ss.getSheetByName(HOJA_MOV);
  if (!sh) return 'No se registró: falta la pestaña Movimientos.';
  const p = interpretarFrase_(String(req.texto || ''), categoriasHoja_(ss), new Date(), tz);
  const col = indices_(sh);
  if (p.devolucion) return marcarDevuelto_(sh, col, p, tz);
  if (!p.monto) return 'No se registró: no encontré el monto. Prueba así: 7,50 almuerzo deuna';
  if (p.tipo === 'prestamo' && !p.persona) return 'No se registró: dime a quién le prestaste, por ejemplo: 400 préstamo Juan';
  const ancho = sh.getLastColumn();
  const ahora = Date.now();
  const id = 'atajo-' + Utilities.getUuid();
  sh.getRange(sh.getLastRow() + 1, 1, 1, ancho).setValues([filaDesde_({
    id: id, fecha: p.fecha, tipo: p.tipo, monto: p.monto, categoria: p.categoria, descripcion: p.descripcion,
    metodo: p.metodo, comprobante_url: '', origen: 'atajo', creado: ahora, actualizado: ahora, borrado: false,
    persona: p.persona, devuelto: '',
  }, col, ancho, tz)]);
  let foto = '';
  if (req.foto && String(req.foto).length > 100) {
    try { guardarFoto_({ id: id, fecha: p.fecha, mime: 'image/jpeg', data: String(req.foto).replace(/^data:[^,]*,/, '').replace(/\s/g, '') }); foto = ' con comprobante'; }
    catch (err) { foto = ' (la foto no se pudo guardar)'; }
  }
  try { actualizarResumen_(); } catch (err) { Logger.log('Resumen: ' + err); }
  const monto = '$' + p.monto.toFixed(2).replace('.', ',');
  if (p.tipo === 'prestamo') return 'Listo: préstamo de ' + monto + ' a ' + p.persona + ' (' + p.metodo + ')' + foto + '. Queda en "Me deben" hasta que te lo devuelva.';
  return 'Listo: ' + (p.tipo === 'ingreso' ? 'ingreso' : 'gasto') + ' de ' + monto + ' en ' + p.categoria + ' (' + p.metodo + ')' +
    (p.fecha !== Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd') ? ', ' + p.fecha : '') + foto + '.';
}

/** "Juan me devolvió 400": marca como devuelto el préstamo pendiente que corresponde. */
function marcarDevuelto_(sh, col, p, tz) {
  const ancho = sh.getLastColumn();
  const datos = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, ancho).getValues() : [];
  const quien = sinTildes_(p.persona);
  const pend = [];
  datos.forEach((f, i) => {
    const b = f[col.borrado];
    if (tipo_(f[col.tipo]) !== 'prestamo' || b === true || String(b).toUpperCase() === 'TRUE' || fechaTexto_(f[col.devuelto], tz)) return;
    const per = sinTildes_(String(f[col.persona] || '').replace(/^'/, ''));
    if (quien && !(per.indexOf(quien) >= 0 || quien.indexOf(per) >= 0)) return;
    pend.push({ i: i, fecha: fechaTexto_(f[col.fecha], tz), monto: Number(f[col.monto]) || 0, persona: String(f[col.persona] || '').replace(/^'/, '') });
  });
  const din = (n) => '$' + n.toFixed(2).replace('.', ',');
  if (!pend.length) return 'No registré nada: no encontré un préstamo pendiente' + (p.persona ? ' a ' + p.persona : '') + '.';
  const personas = pend.map((x) => x.persona).filter((x, i, a) => a.indexOf(x) === i);
  if (!p.persona && personas.length > 1) return 'No registré nada: dime quién te devolvió, por ejemplo: Juan me devolvió 400.';
  pend.sort((a, b) => a.fecha.localeCompare(b.fecha));
  const elegido = p.monto ? pend.find((x) => Math.abs(x.monto - p.monto) < 0.005) : pend[0];
  if (!elegido) {
    return 'No registré nada: ' + personas.join(', ') + ' te debe ' + pend.map((x) => din(x.monto)).join(' y ') +
      ', no ' + din(p.monto) + '. Por ahora solo se marcan devoluciones completas.';
  }
  const hoy = Utilities.parseDate(p.fecha, tz, 'yyyy-MM-dd');
  sh.getRange(elegido.i + 2, col.devuelto + 1).setValue(hoy);
  sh.getRange(elegido.i + 2, col.actualizado + 1).setValue(Date.now());
  try { actualizarResumen_(); } catch (err) { Logger.log('Resumen: ' + err); }
  return 'Listo: marqué como devuelto el préstamo de ' + din(elegido.monto) + ' a ' + elegido.persona + ' (del ' + elegido.fecha + ').';
}

function categoriasHoja_(ss) {
  const sh = ss.getSheetByName(HOJA_PRES);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues()
    .filter((r) => r[0] && !(r[4] === true || String(r[4]).toUpperCase() === 'TRUE'))
    .map((r) => ({ nombre: String(r[0]).replace(/^'/, ''), tipo: String(r[1]) === 'ingreso' ? 'ingreso' : 'gasto' }));
}

const PALABRAS_CATEGORIA_ = [
  ['Alimentación', /almuerz|comida|desayun|cena|merienda|helad|cafe|restaur|pizza|hamburg|snack|pan\b|bebida|jugo|crepe/],
  ['Supermercado', /super|supermaxi|comisariato|\btia\b|\baki\b|mercado|despensa|viveres|tienda/],
  ['Transporte', /gasolin|combustib|taxi|uber|indriver|cabify|\bbus\b|pasaje|parqueader|peaje|mecanic|llanta|carro|auto\b|metro/],
  ['Vivienda', /arriendo|alquiler|condominio|alicuota|hipoteca/],
  ['Servicios básicos', /\bluz\b|electric|\bagua\b|\bgas\b|basura/],
  ['Internet y celular', /internet|celular|recarga|plan\b|netlife|claro|movistar|\bcnt\b/],
  ['Salud', /farmac|medic|doctor|consulta|dentist|clinic|hospital|examen|laborator/],
  ['Educación', /curso|libro|colegi|universidad|matricula|pension|escuela|clase/],
  ['Entretenimiento', /cine|netflix|spotify|disney|juego|fiesta|cross|gym|gimnasio|concierto|bar\b|salida/],
  ['Ropa', /ropa|zapat|camis|pantalon|vestido|chompa/],
  ['Tecnología', /amazon|tecnolog|computador|laptop|cargador|audifon|software|suscripcion/],
  ['Deudas y tarjetas', /interes|comision|cuota de manejo|prestamo|deuda/],
  ['Familia', /familia|regalo|mama|papa|hermano|hijo|navidad/],
  ['Sueldo', /sueldo|salario|nomina|quincena/],
  ['Docencia extra', /docencia|horas extra|tutoria/],
  ['Proyectos', /proyecto|consultoria|freelance/],
];

const METODOS_ = [
  ['Deuna', /\bde ?una\b/],
  ['Débito', /(?:tarjeta de )?debito/],
  ['Tarjeta de crédito', /tarjeta(?: de credito)?|credito|visa|mastercard|diners/],
  ['Efectivo', /efectivo|cash|en mano/],
  ['Transferencia', /transfer\w*/],
];

function sinTildes_(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Saca monto, tipo, método, categoría, fecha y descripción de una frase corta. */
function interpretarFrase_(texto, categorias, hoy, tz) {
  const t = String(texto).normalize('NFC').replace(/\s+/g, ' ').trim();
  const n = sinTildes_(t); // mismo largo que t, así las posiciones coinciden
  const quitar = []; // tramos [inicio, fin) que no van en la descripción
  // Monto: "7 con 50", "7 dólares con 50", "$7,50", "7.50", "1.200", "1,234.56"
  let monto = 0;
  let m = n.match(/(\d+)\s*(?:dolares?|usd)?\s+con\s+(\d{1,2})\b/);
  if (m) {
    monto = Number(m[1]) + Number(m[2].length === 1 ? m[2] + '0' : m[2]) / 100;
    quitar.push([m.index, m.index + m[0].length]);
  } else if ((m = n.match(/\$?\s*(\d+(?:[.,]\d+)*)(\s*(?:dolares?|usd))?/))) {
    let x = m[1];
    if (x.indexOf(',') >= 0 && x.indexOf('.') >= 0) x = x.lastIndexOf(',') > x.lastIndexOf('.') ? x.replace(/\./g, '').replace(',', '.') : x.replace(/,/g, '');
    else if (/^\d{1,3}([.,]\d{3})+$/.test(x)) x = x.replace(/[.,]/g, '');
    else x = x.replace(',', '.');
    monto = Number(x);
    quitar.push([m.index, m.index + m[0].length]);
  }
  monto = isFinite(monto) ? Math.round(monto * 100) / 100 : 0;
  // Préstamos: "400 préstamo Juan", "le presté 50 a Ana"; devoluciones: "Juan me devolvió 400"
  const rDev = /\b(?:me |te )?(?:devolvi\w*|devolucion(?: de)?|pagaron el prestamo|pago el prestamo)\b/.exec(n);
  const rPres = rDev ? null : /\b(?:le |les )?(?:prestamo|preste|prestado|prestada|prestar)\b(?:\s+(?:a|para|de)\b)?/.exec(n);
  if (rDev) quitar.push([rDev.index, rDev.index + rDev[0].length]);
  if (rPres) quitar.push([rPres.index, rPres.index + rPres[0].length]);
  const tipo = rPres ? 'prestamo' : (!rDev && /\b(ingreso|me pagaron|cobre|recibi|sueldo|salario|quincena)\b/.test(n)) ? 'ingreso' : 'gasto';
  let metodo = 'Transferencia';
  for (const [nombre, re] of METODOS_) {
    const r = new RegExp('(?:\\b(?:pague |pagado )?(?:con|en|por) )?(?:' + re.source + ')').exec(n);
    if (r) { metodo = nombre; quitar.push([r.index, r.index + r[0].length]); break; }
  }
  // Fecha: hoy, o "ayer" / "anteayer"
  const rf = /\b(ante)?ayer\b/.exec(n);
  const dias = rf ? (rf[1] ? 2 : 1) : 0;
  if (rf) quitar.push([rf.index, rf.index + rf[0].length]);
  const fecha = Utilities.formatDate(new Date(hoy.getTime() - dias * 86400000), tz, 'yyyy-MM-dd');
  // Categoría: primero el nombre de una de tus categorías, luego palabras clave
  const delTipo = categorias.filter((c) => c.tipo === tipo);
  let categoria = (rPres || rDev) ? 'Préstamo' : '';
  const porNombre = categoria ? null : delTipo.find((c) => n.indexOf(sinTildes_(c.nombre)) >= 0);
  if (porNombre) categoria = porNombre.nombre;
  if (!categoria) {
    for (const [nombre, re] of PALABRAS_CATEGORIA_) {
      if (!re.test(n)) continue;
      const c = delTipo.find((x) => sinTildes_(x.nombre) === sinTildes_(nombre));
      if (c || !delTipo.length) { categoria = c ? c.nombre : nombre; break; }
    }
  }
  if (!categoria) {
    const otros = delTipo.find((c) => /^otros/.test(sinTildes_(c.nombre)));
    categoria = otros ? otros.nombre : (tipo === 'ingreso' ? 'Otros ingresos' : 'Otros');
  }
  // Descripción: la frase sin el monto, el método ni la fecha
  let desc = '';
  for (let i = 0; i < t.length; i++) desc += quitar.some((q) => i >= q[0] && i < q[1]) ? ' ' : t[i];
  desc = desc.replace(/\s+/g, ' ').trim().replace(/^(pagu[eé]|gast[eé])\s+/i, '').replace(/^(de|en|por|con)\s+/i, '').replace(/\s+(de|en|por|con)$/i, '').trim();
  let persona = '';
  if (rPres || rDev) {
    // Lo que queda es la persona y, después de "para" o "por", el motivo
    const partes = desc.split(/\s+(?:para|por|porque)\s+/i);
    persona = partes.shift().replace(/^(a|al|la|el)\s+/i, '').replace(/\s+(me|te|ya)$/i, '').trim();
    persona = persona.replace(/(^|\s)\S/g, (x) => x.toUpperCase());
    desc = partes.join(' ').trim();
    desc = desc ? desc.charAt(0).toUpperCase() + desc.slice(1) : (persona ? 'Préstamo a ' + persona : 'Préstamo');
  } else desc = desc ? desc.charAt(0).toUpperCase() + desc.slice(1) : categoria;
  return { monto: monto, tipo: tipo, metodo: metodo, fecha: fecha, categoria: categoria, descripcion: desc,
    persona: persona, devolucion: !!rDev };
}

function texto_(s) {
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT);
}

/* ---------- bandeja de Claude ---------- */

/** Ejecútala una vez si quieres que lo que registra Claude entre a la hoja cada hora, aunque no abras la app. */
function instalarActivador() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'importarBandeja')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('importarBandeja').timeBased().everyHours(1).create();
  Logger.log('Listo: la bandeja se revisará cada hora.');
}

function importarBandeja() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const n = importarBandeja_();
    if (n) actualizarResumen_();
    Logger.log('Importados: ' + n);
  } finally { lock.releaseLock(); }
}

/**
 * Lee los CSV que Claude crea en la carpeta "Bolsillo - Bandeja" de tu Drive y los pasa a Movimientos.
 * Columnas: id, fecha, tipo, monto, categoria, descripcion, metodo (comprobante_url opcional).
 * Cada archivo procesado se renombra "importado ..." y no se vuelve a leer; un id repetido nunca se duplica.
 */
function importarBandeja_() {
  const carpeta = carpetaBandeja_();
  if (!carpeta) return 0;
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const sh = ss.getSheetByName(HOJA_MOV);
  const col = indices_(sh);
  const ancho = sh.getLastColumn();
  const existentes = new Set(sh.getLastRow() > 1
    ? sh.getRange(2, col.id + 1, sh.getLastRow() - 1, 1).getValues().map((r) => String(r[0])) : []);
  const yo = Session.getEffectiveUser().getEmail();
  const nuevas = [];
  const archivos = carpeta.getFiles();
  while (archivos.hasNext()) {
    const f = archivos.next();
    const nombre = f.getName();
    if (/^(importado|revisar) /i.test(nombre) || !/\.csv$/i.test(nombre)) continue;
    const dueno = f.getOwner();
    if (!dueno || dueno.getEmail() !== yo) continue; // solo archivos de tu propio Drive
    let filas;
    try { filas = Utilities.parseCsv(f.getBlob().getDataAsString('UTF-8').replace(/^﻿/, '')); }
    catch (e) { f.setName('revisar ' + nombre); f.setDescription('No se pudo leer el CSV: ' + e); continue; }
    const cab = (filas.shift() || []).map((h) => String(h).trim().toLowerCase());
    const c = (n) => cab.indexOf(n);
    let ok = 0, malas = 0, repetidas = 0;
    filas.forEach((r) => {
      if (r.every((v) => String(v).trim() === '')) return;
      const v = (n) => (c(n) >= 0 ? String(r[c(n)] || '').trim() : '');
      const monto = Number(v('monto').replace(',', '.'));
      const fecha = v('fecha');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !(monto > 0)) { malas++; return; }
      const id = 'claude-' + (v('id') || Utilities.getUuid()).replace(/^claude-/, '');
      if (existentes.has(id)) { repetidas++; return; }
      existentes.add(id);
      const ahora = Date.now();
      nuevas.push(filaDesde_({
        id: id, fecha: fecha, tipo: tipo_(v('tipo')), monto: Math.round(monto * 100) / 100,
        persona: v('persona'), devuelto: v('devuelto'),
        categoria: v('categoria') || 'Otros', descripcion: v('descripcion'), metodo: v('metodo') || 'Transferencia',
        comprobante_url: v('comprobante_url'), origen: 'claude', creado: ahora, actualizado: ahora, borrado: false,
      }, col, ancho, tz));
      ok++;
    });
    f.setName('importado ' + nombre);
    f.setDescription(ok + ' importados, ' + repetidas + ' ya estaban, ' + malas + ' con datos no válidos');
  }
  if (nuevas.length) sh.getRange(sh.getLastRow() + 1, 1, nuevas.length, ancho).setValues(nuevas);
  return nuevas.length;
}

function carpetaBandeja_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('BANDEJA_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { props.deleteProperty('BANDEJA_ID'); } }
  const yo = Session.getEffectiveUser().getEmail();
  const it = DriveApp.getFoldersByName(CARPETA_BANDEJA);
  while (it.hasNext()) {
    const f = it.next();
    const dueno = f.getOwner();
    if (dueno && dueno.getEmail() === yo && !f.isTrashed()) { props.setProperty('BANDEJA_ID', f.getId()); return f; }
  }
  return null;
}

/* ---------- ayudantes ---------- */

function filaDesde_(m, col, ancho, tz) {
  const fila = new Array(ancho).fill('');
  fila[col.id] = String(m.id);
  fila[col.fecha] = /^\d{4}-\d{2}-\d{2}$/.test(m.fecha) ? Utilities.parseDate(m.fecha, tz, 'yyyy-MM-dd') : m.fecha;
  fila[col.tipo] = tipo_(m.tipo);
  fila[col.monto] = Number(m.monto) || 0;
  fila[col.categoria] = seguro_(m.categoria);
  fila[col.descripcion] = seguro_(m.descripcion);
  fila[col.metodo] = seguro_(m.metodo);
  fila[col.comprobante_url] = String(m.comprobante_url || '');
  fila[col.origen] = seguro_(m.origen || 'app');
  fila[col.creado] = Number(m.creado) || Date.now();
  fila[col.actualizado] = Number(m.actualizado) || Date.now();
  fila[col.borrado] = !!m.borrado;
  fila[col.persona] = seguro_(m.persona || '');
  fila[col.devuelto] = /^\d{4}-\d{2}-\d{2}$/.test(m.devuelto || '') ? Utilities.parseDate(m.devuelto, tz, 'yyyy-MM-dd') : '';
  return fila;
}

/** Evita que un texto que empieza con = + - @ se interprete como fórmula. */
function seguro_(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function indices_(sh) {
  const ancho = Math.max(sh.getLastColumn(), 1);
  const cab = sh.getRange(1, 1, 1, ancho).getValues()[0].map(String);
  const col = {};
  let ultima = cab.length;
  while (ultima > 0 && cab[ultima - 1] === '') ultima--;
  CABECERA.forEach((n) => {
    let i = cab.indexOf(n);
    if (i < 0) {
      // Columna nueva de una versión más reciente: se agrega al final, sin tocar tus datos
      i = ultima++;
      sh.getRange(1, i + 1).setValue(n).setFontWeight('bold');
      cab[i] = n;
    }
    col[n] = i;
  });
  return col;
}

function tipo_(v) {
  const t = sinTildes_(String(v || '')).trim();
  if (t.indexOf('ing') === 0) return 'ingreso';
  if (t.indexOf('prest') === 0) return 'prestamo';
  return 'gasto';
}

function fechaTexto_(v, tz) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function salida_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
