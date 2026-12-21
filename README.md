# PieCm — mide tu talla de pie con la cámara del móvil

**Publicada en GitHub Pages: https://whatmarketing.github.io/piecm/** · Código: https://github.com/whatmarketing/piecm

Web app (PWA, sin dependencias ni backend) que mide la longitud del pie en **centímetros reales** con la cámara del móvil y devuelve la talla según una guía en cm. Sirve con folio, **sin folio** (una tarjeta o el DNI junto al pie) o a partir de **un zapato que ya te va bien**.

```
referencia en el suelo  →  foto desde arriba  →  esquinas de la referencia  →  ortofoto métrica  →  talón + punta  →  cm + talla
```

Todo el procesamiento ocurre en el dispositivo: ninguna imagen sale del navegador.

## Modos de medida

| Modo | Referencia | Dónde va el pie | Cómo se mide |
|---|---|---|---|
| **Folio · sobre el folio** | A4, Carta o A3 | Encima del papel | Automático: se segmenta el pie sobre el papel y se colocan talón y punta solos; arrastrables para afinar |
| **Folio · al lado del folio** | A4, Carta o A3 | En el suelo, junto al papel | Manual: ortofoto ampliada 140/105 mm alrededor del folio; arrastras talón y punta |
| **Tarjeta o DNI** (sin folio) | Tarjeta bancaria o DNI (54 × 85,6 mm) | En el suelo, junto a la tarjeta, con el lado largo paralelo al pie | Manual: ortofoto ampliada alrededor de la tarjeta; sirve el pie o la plantilla de un zapato que ya te vaya bien |
| **Zapato que ya va bien** | La talla impresa dentro del zapato | — | Eliges la talla y la app da el rango de longitud de pie equivalente |

### Por qué hace falta una referencia de tamaño

Una sola cámara no puede saber distancias absolutas: una foto sin un objeto de tamaño conocido solo da proporciones. Por eso la medición siempre usa una referencia métrica en el mismo plano que el pie: un folio, o una tarjeta/DNI (formato ID-1: 85,6 × 54 mm, igual en cualquier banco o DNI español). Para el caso «zapato que ya me va bien», la referencia es la propia etiqueta de talla del zapato: una foto del zapato sin referencia no da centímetros, pero su talla impresa sí es el dato fiable; y si quieres medir, la plantilla del zapato colocada junto a una tarjeta se mide igual que un pie.

## Cómo funciona

1. **Detección de la referencia** — umbral de Otsu sobre luminancia, componente conexa mayor, envolvente convexa, simplificación Douglas–Peucker a 4 vértices y ajuste de rectas por mínimos cuadrados. En modo tarjeta se elige el componente claro con forma de rectángulo macizo de proporción 85,6/54 (relleno sobre su cuadrilátero ≥ 0,82). Después se refina cada lado a resolución completa cruzando el umbral de luminancia con interpolación subpíxel (error típico < 1 px). Si no hay detección, se parte de un cuadrilátero con la proporción de la referencia y se coloca a mano con la lupa.
2. **Homografía y ortofoto** — con las 4 esquinas se calcula la homografía plano→imagen y se rectifica a una ortofoto de **4 px/mm** (3 px/mm en A3; 3 px/mm en folio al lado; 2,5 px/mm en A3 al lado; 4 px/mm en tarjeta), con una regla en cm y cuadrícula de 1 cm dibujadas sobre ella. La perspectiva desaparece: la ortofoto es una vista cenital a escala. La orientación (referencia vertical o tumbada en la foto) se deduce comparando los lados; si la foto tiene mucha inclinación, se corrige con «Girar folio 90°».
3. **Segmentación del pie** (solo folio con el pie encima) — dentro del papel se estima el color de referencia (mediana de 4 parches en las esquinas) y se marca como pie todo píxel con crominancia distinta o mucho más oscuro; cierre morfológico, componente mayor y relleno de huecos. Las sombras neutras no entran; un calcetín blanco sobre folio blanco sí se pierde (la app lo avisa).
4. **Medición** — en modo automático: eje principal por PCA sobre el contorno, búsqueda de la dirección de máxima extensión (±14°), extremos promediados en una banda de 0,6 mm y comprobación de que la punta es el extremo más ancho (antepié). En los modos ampliados (al lado del folio o tarjeta) los puntos de talón y punta se colocan a mano sobre la ortofoto; la distancia se calcula con la escala exacta de la homografía. Todos los puntos son arrastrables y admiten flechas del teclado (1 mm; Mayús, 5 mm).
5. **Talla** — la longitud se mapea a la guía de tallas (por defecto EU/España, punto París; ver `js/sizes.js`).

## Cómo usarla

Requisitos: cámara del móvil y **contexto seguro** (HTTPS o `localhost`), porque los navegadores solo permiten `getUserMedia` ahí.

### En local

```bash
cd talla-pie
bun serve.js            # http://localhost:4173  (o: PORT=8080 bun serve.js)
# alternativas: python -m http.server 4173   |   npx serve -l 4173
```

En el ordenador se puede probar todo el flujo con **«Usar una foto»** (no requiere cámara). En el móvil, abre **https://whatmarketing.github.io/piecm/** (HTTPS: la cámara del navegador solo funciona en HTTPS o localhost). La rama `main` se publica sola en GitHub Pages con cada `git push`.

### En el móvil

1. **Elige la referencia en Inicio**: «Folio» (A4, Carta o A3) o «Tarjeta o DNI» (sin folio). Con folio, elige también si el pie va **sobre el folio** o **al lado del folio** (útil para pies grandes, hasta ~32 cm, o si no quieres pisar el papel). Con tarjeta/DNI, apoya el pie en el suelo y coloca la tarjeta a su lado con el lado largo paralelo al pie (sirve también la plantilla de un zapato que ya te vaya bien).
2. **Abre la cámara** (o «Usar una foto»), sujeta el móvil paralelo al suelo a unos 80–100 cm, encaja la referencia en la guía y dispara. Que se vea entera la referencia y, en los modos «al lado» o tarjeta, el pie completo.
3. **Ajusta las esquinas** de la referencia con los 4 puntos; al arrastrar aparece una lupa para afinar al píxel. Si la referencia está tumbada en la foto, selecciona «Tumbado» (normalmente se detecta solo).
4. **Revisa la medición**: la ortofoto muestra la regla en cm, la cuadrícula y los puntos de talón y punta. Con el pie sobre el folio se colocan solos; en los demás modos arrástralos hasta los extremos del pie (o de la plantilla). La talla y la tabla se actualizan al momento.
5. **¿Tienes un zapato que ya te va bien?** Pulsa la tarjeta «¿Tienes un zapato que ya te va bien?» en Inicio, elige la talla que pone dentro del zapato y verás el rango de longitud de pie equivalente.

La app se puede instalar como PWA y funciona sin conexión (service worker).

## Precisión y límites

- **Precisión típica: ±2 mm** (≈ media talla) si la referencia se encaja bien; el error de la medición depende sobre todo de la colocación de las esquinas, no del pie. En los modos manuales (tarjeta o pie al lado) depende de lo fino que se coloquen talón y punta (la lupa y el zoom de la ortofoto ayudan; con las flechas del teclado se afina al milímetro).
- **Orientación de la referencia**: se deduce comparando los lados; es fiable con el móvil inclinado menos de ~45°. Con inclinaciones mayores (p. ej. foto muy en escorzo) usa el botón **«Girar folio 90°»** en la pantalla de medición o el selector de la pantalla de ajuste.
- **Pies que sobresalen del folio**: la app lo detecta y avisa (los dedos se salen del área segmentada). Solución: A3, modo «Al lado del folio» (hasta ~32 cm), tarjeta/DNI junto al pie, o arrastrar el punto de la punta hasta el extremo real (la ortofoto incluye 20 mm de margen exterior).
- **Calcetín blanco sobre folio blanco**: no se distingue del papel; usa pie descalzo o calcetín oscuro (en los modos manuales da igual el color).
- **Tarjeta/DNI**: funciona mejor con tarjetas claras (la detección automática busca un rectángulo claro); con tarjetas oscuras o de colores, coloca las 4 esquinas a mano con la lupa. El formato ID-1 (85,6 × 54 mm) es el de cualquier tarjeta bancaria, DNI o carné.
- **Foto de un zapato sin referencia**: no da centímetros. Usa la talla impresa en el zapato (diálogo «zapato que ya te va bien») o mide su plantilla junto a una tarjeta en el modo «Tarjeta o DNI».
- **Sin LiDAR ni AR**: no se usan porque no están disponibles de forma fiable en web móvil (iOS Safari no tiene WebXR AR). La referencia física resuelve la escala con más precisión que la profundidad estimada.
- La talla final depende de la horma de cada marca; la guía es orientativa.
- La guía de tallas por defecto es el sistema europeo (punto París): `talla = (cm_pie + 1,5) × 1,5`, con cortes en el punto medio entre tallas.

## Personalizar la guía de tallas

Edita `js/sizes.js`:

```js
export const SIZE_GUIDE = {
  system: 'EU',
  label: 'Talla EU · España',
  rows: [
    { size: 35, cm: 21.8 },
    { size: 42, cm: 26.5 },
    // cada fila: talla y longitud de pie (cm) central; si tu guía da rangos, usa el punto medio
  ],
};
```

Los rangos que se muestran se calculan solos (cortes en los puntos medios). La tabla de la interfaz y la talla recomendada salen de aquí.

## Estructura

```
index.html              pantallas: inicio (referencia folio/tarjeta, colocación, zapato), cámara, ajustar, medición + diálogos de guía y zapato
css/styles.css          tema oscuro, componentes y adaptación móvil/escritorio
js/geometry.js          homografía, rectificación bilineal, hull convexo, Douglas–Peucker, ajuste de rectas, PCA
js/vision.js            referencias (papel A4/Carta/A3 y tarjeta/DNI), detección + refinado, ortofotos (encima, al lado, tarjeta), segmentación del pie y medición
js/sizes.js             guía de tallas (editable) y utilidades de formato
js/app.js               cámara, estados de pantalla, arrastre de esquinas/marcadores, lupa, regla en canvas, diálogos, historial
manifest.webmanifest    PWA (instalable, standalone)
sw.js                   caché offline
serve.js                servidor estático local (Bun)
icons/                  iconos 192/512 PNG + SVG (generados por tools/make_icons.py)
tests/                  test sintético del núcleo + generador de fotos de muestra
tools/make_icons.py     regenera los iconos PNG (solo zlib/struct de Python)
```

## Pruebas

```bash
bun tests/core.test.mjs      # 6 escenarios sintéticos + guía de tallas (sin navegador)
bun tests/make_samples.mjs   # genera tests/sample-*.png para probar en el navegador
```

`tests/core.test.mjs` proyecta referencias y pies con una **cámara pinhole** realista (inclinación, yaw, focal, altura) y comprueba el pipeline completo (8 escenarios): error de esquinas < 1 px tras el refinado, medición dentro de ±0,2 cm en A4/A3, folio girado 90°, inclinación fuerte 50° con orientación forzada, pie que sobresale, escena sin folio, **tarjeta/DNI junto al pie** (detección de la tarjeta por proporción, esquinas < 1 px, escala exacta a 26,6 cm) y **folio con el pie al lado** (orto ampliada, pie visible y escala exacta a 27,0 cm). Resultado actual: todo correcto, con errores de medición de 0,1–0,2 cm en el modo automático y exactitud de escala < 0,05 cm en los modos manuales.

Fotos de muestra (`bun tests/make_samples.mjs`):

| Archivo | Escena | Resultado esperado |
|---|---|---|
| `tests/sample-a4.png` | A4 vertical, pie 26,5 cm | 26,5 cm · talla 42 (automático) |
| `tests/sample-a4-landscape.png` | A4 tumbado (yaw 92°), pie 27,3 cm | 27,3 cm · talla 43 (automático) |
| `tests/sample-card.png` | Sin folio: tarjeta junto al pie, 26,6 cm | puntos manuales → 26,6 cm · talla 42 |
| `tests/sample-beside.png` | A4 con el pie al lado, 27,0 cm | puntos manuales → 27,0 cm · talla 43 |
| `tests/sample-empty.png` | A4 vacío, sin pie | aviso + puntos manuales (24 cm) |
| `tests/sample-nopaper.png` | solo suelo | aviso «no se ha detectado el folio» |

Flujo probado en navegador (Chromium, 390×844, 320×640, 768×1024 y 1366×900): inicio (folio / tarjeta) → foto → ajuste automático → medición → arrastre de marcadores → giro de folio → guía → diálogo del zapato → cámara en directo (stream sintético) → captura → medición; sin errores de consola, sin desbordes horizontales y con contraste y nombres accesibles correctos. En los modos manuales, los valores medidos tras arrastrar talón y punta a los extremos reales del pie fueron 26,6 cm (talla 42, tarjeta) y 27,0 cm (talla 43, folio al lado).

## Privacidad

No hay servidor ni analítica: las fotos y los cálculos se quedan en el navegador. El service worker solo cachea los archivos estáticos de la propia app.
