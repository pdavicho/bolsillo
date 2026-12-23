# Bolsillo · control de gastos para tu iPhone

App web instalable (PWA). Funciona sin internet, guarda todo en tu iPhone y, si la conectas, copia cada movimiento a una hoja de Google Sheets en tu Drive. Esa hoja es la que Claude lee para ayudarte a gestionar tus gastos.

## Qué hace

- **Registrar** gastos e ingresos en segundos: monto, categoría con emoji, fecha, método (Transferencia por defecto, Débito, Tarjeta, Efectivo, Deuna) y descripción.
- **Foto del comprobante**: tomas la foto o eliges la captura de la transferencia; se comprime en el teléfono y, al sincronizar, se guarda en la carpeta *Bolsillo - Comprobantes* de tu Drive con su enlace en la hoja.
- **Meta de ahorro mensual**: barra en el Resumen con lo que llevas ahorrado este mes (ingresos menos gastos) frente a tu meta, cuánto te falta o cuánto más puedes gastar por día sin bajar de ella. Se cambia en **Ajustes** y se guarda en la pestaña *Config* de la hoja.
- **Saldo inicial del mes**: en **Ajustes → Inicio del mes** pones con cuánto empezaste el mes; el balance arranca ahí, sin contarlo como ingreso. Ahí mismo puedes marcar la meta de ese mes como cumplida.
- **Préstamos**: el tipo *Préstamo* guarda a quién le prestaste. No cuenta como gasto ni afecta la meta de ahorro, pero baja el balance del mes; queda en la lista **Me deben** del Resumen hasta que tocas *Devuelto*, y lo devuelto vuelve al balance sin contar como ingreso.
- **Resumen del mes**: balance, ingresos, gastos, dona por categoría, comparación con el mes anterior al mismo día, cuánto te queda por día y a qué ritmo vas a cerrar el mes.
- **Presupuesto por categoría**: barras que se ponen amarillas al 85 % y rojas al pasarte.
- **Movimientos**: búsqueda, filtros y el filtro *Sin comprobante* para ver qué te falta respaldar.
- **Pegar movimientos**: Claude te prepara líneas desde tus comprobantes y las agregas de una vez (detecta duplicados).
- **Respaldo**: exportar CSV, respaldo completo en JSON (con fotos) y restaurar.

## Archivos

| Archivo | Para qué |
|---|---|
| `index.html`, `styles.css`, `app.js` | La app |
| `manifest.webmanifest`, `sw.js`, `icons/` | Instalación y uso sin internet |
| `apps-script/Code.gs` | Script de la hoja: sincroniza con la app e importa lo que registra Claude |

## Paso 1 · Publicar la app (GitHub Pages, gratis)

El repositorio `pdavicho/bolsillo` ya tiene todos los archivos. Pages gratis necesita que sea público (el código no lleva datos tuyos; los datos viven en tu iPhone y en tu hoja).

1. En el repositorio: **Settings → General → Danger Zone → Change visibility → Make public**.
2. **Settings → Pages → Build and deployment → Deploy from a branch → main / (root) → Save**.
3. En uno o dos minutos queda en `https://pdavicho.github.io/bolsillo/`. Para ver solo la demostración con datos de ejemplo: `https://pdavicho.github.io/bolsillo/?demo`.

## Paso 2 · Instalarla en el iPhone

1. Abre esa dirección en **Safari**.
2. Toca **Compartir → Agregar a pantalla de inicio**.
3. Ábrela siempre desde el ícono: así tiene su propio almacenamiento y Safari no borra los datos.

Ya puedes usarla sin hoja. El punto de color junto al mes te dice el estado de la sincronización (gris: sin hoja, amarillo: por enviar, verde: al día, rojo: error).

## Paso 3 · Conectar tu hoja de Google Sheets

1. Crea una hoja nueva en Google Sheets, por ejemplo *Bolsillo – Finanzas*.
2. **Extensiones → Apps Script**. Borra lo que haya en `Código.gs` y pega todo `apps-script/Code.gs`. Guarda.
3. Arriba elige la función **setup** y toca **Ejecutar**. Google te pedirá permisos (hoja y Drive, para guardar las fotos). Como el script es tuyo, verás “Google no verificó esta app”: **Configuración avanzada → Ir a … (no seguro)** y **Permitir**.
4. Abre **Registro de ejecución**: ahí aparece *Tu clave para la app es: …*. Cópiala. No la escribas en la hoja.
5. **Implementar → Nueva implementación → tipo App web**:
   - Ejecutar como: **Yo**
   - Quién tiene acceso: **Cualquier usuario** (la app necesita llamar sin iniciar sesión; sin la clave el script no entrega ni guarda nada).
   - **Implementar** y copia la **URL de la app web** (termina en `/exec`).
6. En Bolsillo: **Ajustes → Sincronizar con Google Sheets**, pega la URL y la clave y toca **Guardar y sincronizar**.

La hoja queda con cuatro pestañas:

- **Movimientos**: una fila por movimiento (`id, fecha, tipo, monto, categoria, descripcion, metodo, comprobante_url, origen, creado, actualizado, borrado, persona, devuelto`). `tipo` es gasto, ingreso o prestamo; en un préstamo, `persona` es a quién le prestaste y `devuelto` la fecha en que te lo devolvió. Si tu hoja es de una versión anterior, el script agrega esas columnas solo. Lo eliminado en la app queda con `borrado = TRUE`.
- **Presupuestos**: tus categorías y el presupuesto mensual de cada una.
- **Resumen**: ahorro de cada mes frente a la meta, lo prestado y lo devuelto, la lista de lo que te deben y totales por mes, tipo y categoría. Lo reescribe el script en cada sincronización (sin fórmulas, así no da error con la hoja vacía); no lo edites a mano.
- **Config**: la meta de ahorro (`meta_ahorro`) y, por mes, el saldo inicial (`saldo_inicial_2026-12`) y si la meta se dio por cumplida (`meta_cumplida_2026-12`). Si la cambias aquí, la app la toma en la siguiente sincronización.

Puedes agregar filas a mano en *Movimientos* (basta con fecha, tipo, monto y categoría): el script les pone un id y bajan a la app en la siguiente sincronización. Si cambias el script más adelante, usa **Implementar → Gestionar implementaciones → Editar → Nueva versión** para que la URL siga siendo la misma.

## Atajo del iPhone: registrar un gasto en segundos

Con un atajo de la app **Atajos** registras un gasto diciendo o escribiendo una frase, por ejemplo `7,50 almuerzo deuna`, `ayer 24 gasolina con tarjeta` o `me pagaron la quincena 1450`. También préstamos: `400 préstamo Juan` (queda en *Me deben*) y `Juan me devolvió 400` (lo marca como devuelto; por ahora solo devoluciones completas). El script saca el monto, el método (Deuna, tarjeta, débito, efectivo; si no dices nada, Transferencia), la categoría (por tus categorías o palabras como almuerzo, gasolina, farmacia) y la fecha (hoy, o "ayer"). Lo guarda directo en *Movimientos* con origen `atajo`, y la app lo trae en la siguiente sincronización. Si algo quedó mal, se corrige en la app.

Necesitas la **URL** de la app web (la que pusiste en Bolsillo) y la **clave** (en Apps Script: ⚙ Configuración del proyecto → Propiedades de la secuencia de comandos → `TOKEN`).

**Atajo "Registrar gasto"** (3 acciones):
1. *Solicitar entrada* (o *Pedir entrada*): tipo Texto, pregunta "¿Cuánto y en qué?".
2. *Obtener contenido de URL*: la URL `/exec`; en *Mostrar más*: Método **POST**, Cuerpo de la solicitud **JSON**, con tres campos de texto: `token` = tu clave, `action` = `rapido`, `texto` = la variable *Entrada proporcionada*.
3. *Mostrar notificación*: con la variable *Contenido de la URL*. Ahí ves lo que se registró.

Luego: *Añadir a pantalla de inicio*, o úsalo con Siri ("Oye Siri, registrar gasto"), con el botón de acción o con el toque posterior (Ajustes → Accesibilidad → Tocar → Toque posterior).

**Atajo "Comprobante a Bolsillo"** (desde Compartir en Fotos):
1. En la información del atajo, activa *Mostrar en la hoja para compartir* y deja que reciba solo **Imágenes**.
2. *Redimensionar imagen*: ancho 1400.
3. *Convertir imagen*: formato JPEG.
4. *Codificar con Base64*: saltos de línea **Ninguno**.
5. *Solicitar entrada*, igual que arriba.
6. *Obtener contenido de URL*, igual que arriba, con un cuarto campo `foto` = la variable *Texto codificado en Base64*.
7. *Mostrar notificación* con *Contenido de la URL*.

La foto se guarda en *Bolsillo - Comprobantes* y queda enlazada al movimiento. No compartas estos atajos con nadie: llevan tu clave.

## Cómo te ayuda Claude

- **Leer y analizar**: Claude lee tu hoja desde tu Google Drive para darte resúmenes, avisarte si una categoría va pasada y comparar meses.
- **Registrar por su cuenta**: cuando le mandas un comprobante (o, más adelante, cuando revise los avisos del banco y las facturas de tu correo), Claude deja un archivo CSV en la carpeta **Bolsillo - Bandeja** de tu Drive. El script lo pasa a *Movimientos* con origen `claude`, sin duplicar (cada línea lleva un id), y la app lo muestra como *registrado por Claude* para que lo revises.
  - La carpeta la crea Claude con tu permiso, porque solo puede escribir en archivos que él mismo creó. No necesita ninguna clave.
  - El script revisa la bandeja cada vez que la app sincroniza. Para que también lo haga cada hora sin abrir la app, ejecuta una vez la función **instalarActivador** en Apps Script.
  - Cada archivo procesado se renombra `importado …`, con una nota de cuántas líneas entraron. Solo se leen archivos de tu propio Drive.
- **Compras con tarjeta de crédito**: cada compra cuenta como gasto el día que la haces (método *Tarjeta de crédito*). El pago del corte de la tarjeta no se registra como gasto, para no contarlo dos veces; solo los intereses o comisiones van como gasto en *Deudas y tarjetas*.
- **Pegar a mano** (opcional): en **Ajustes → Pegar movimientos** puedes pegar líneas `fecha; tipo; monto; categoría; descripción; método`.

## Actualizar la app

Si la versión nueva trae cambios en `apps-script/Code.gs`, pega el archivo completo en Apps Script, guarda y luego **Implementar → Gestionar implementaciones → Editar (lápiz) → Versión: Nueva versión → Implementar**. La URL y la clave siguen iguales.


Cuando cambies algo, sube los archivos y cambia `CACHE` en `sw.js` (por ejemplo `bolsillo-v1.1.1`). Al abrirla con internet, el iPhone descarga la versión nueva.

## Notas

- Moneda: dólares, formato de Ecuador. Zona horaria de la hoja: America/Guayaquil.
- Si dejas de usar la hoja, exporta un respaldo JSON de vez en cuando.
- Las fotos se guardan en tu Drive sin compartir con nadie.
