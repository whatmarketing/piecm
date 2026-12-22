# PieCm — mide tu talla de pie con la cámara del móvil

**Publicada en GitHub Pages: https://whatmarketing.github.io/piecm/** · Código: https://github.com/whatmarketing/piecm

Web app (PWA, sin dependencias ni backend) que mide la longitud del pie en **centímetros reales** con la cámara del móvil y devuelve la talla según una guía en cm. Sirve con folio, **sin folio** (una tarjeta o el DNI junto al pie) o a partir de **un zapato que ya te va bien**.

```
foto (referencia + pie donde sea) → detector de contornos → ortofoto métrica de toda la foto → pie automático → talón + punta → cm + talla
```

Todo el procesamiento ocurre en el dispositivo: ninguna imagen sale del navegador.

## Modos de medida

| Modo | Referencia | Dónde va el pie | Cómo se mide |
|---|---|---|---|
| **Folio · sobre el folio** | A4, Carta o A3 | Encima del papel | Automático: se segmenta el pie sobre el papel y se colocan talón y punta solos; arrastrables para afinar |
| **Folio · al lado del folio** | A4, Carta o A3 | En el suelo, junto al papel, **donde quieras** | Automático: la ortofoto cubre toda la foto y el pie se busca en cualquier punto respecto al folio |
| **Tarjeta o DNI** (sin folio) | Tarjeta bancaria o DNI (54 × 85,6 mm) | En el suelo, **en cualquier posición**: al lado, arriba, abajo, diagonal, girado… | **Todo automático**: la app detecta el DNI/tarjeta y el pie por separado en toda la foto y mide el pie; sirve el pie o la plantilla de un zapato que ya te vaya bien |
| **Zapato que ya va bien** | La talla impresa dentro del zapato | — | Eliges la talla y la app da el rango de longitud de pie equivalente |

**No hace falta «cuadrar» nada**: la referencia y el pie pueden estar en sitios distintos de la foto, separados y girados. La app endereza **el plano del suelo completo** (hasta ~1 × 1 m alrededor de la referencia) usando la homografía del DNI/folio, y busca el pie en toda la ortofoto.

### Por qué hace falta una referencia de tamaño

Una sola cámara no puede saber distancias absolutas: una foto sin un objeto de tamaño conocido solo da proporciones. Por eso la medición siempre usa una referencia métrica en el mismo plano que el pie: un folio, o una tarjeta/DNI (formato ID-1: 85,6 × 54 mm, igual en cualquier banco o DNI español). Para el caso «zapato que ya me va bien», la referencia es la propia etiqueta de talla del zapato; y si quieres medir, la plantilla del zapato colocada junto a una tarjeta se mide igual que un pie.

## Cómo funciona

El detector de DNI/folio sigue el esquema de los escáneres de documentos libres (jscanify, microG GmsCore `DocumentEdges`, ClearScan `DocumentEdgeDetector`, T8RIN ImageToolbox `DocumentDetector`): **bordes/umbrales → cierre morfológico → contornos → envolvente → approxPolyDP (Douglas–Peucker) → validar cuadrilátero**, implementado en JavaScript puro y complementado con máscaras de color y verificación por el pie.

1. **Bordes y máscaras** — mapa de bordes de color (suavizado + Sobel por canal RGB, el de mayor gradiente, con no-máximos) → umbrales alto y bajo; siluetas cerradas por relleno desde el borde; máscaras binarias Otsu (claro/oscuro, con umbral en el centro de la meseta para clases muy desiguales), desviación de crominancia respecto al color dominante, saturación y umbral adaptativo. Además una **máscara de fondo local** (medianas por bloques con filtro espacial de medianas 7×7): separa cualquier objeto del suelo aunque la tarjeta sea casi del color de la baldosa, con luz desigual o viñeteo. Algo de refuerzo: si nada tuviera confianza alta, entra un detector por líneas Hough orientado.
2. **Contornos → cuadrilátero** — cada componente se rellena (texto, foto o chip del DNI no afectan), se traza su contorno exterior (Moore), se aproxima con Douglas–Peucker probando varios épsilon (0,012–0,05 del perímetro) y se reajusta cada lado por mínimos cuadrados; se valida convexidad, rectangularidad, área, compactitud y desviación de la polilínea al cuadrilátero (un bulto o una junta pegada a la tarjeta se descarta). Las uniones finas con redes de juntas de baldosa se rompen erosionando el relleno antes de etiquetar núcleos, que luego se vuelven a dilatar por componente. En el caso de la tarjeta sobre baldosa clara con juntas, la máscara de fondo local la aísla por color aunque las juntas toquen su contorno.
3. **Validación de candidatos** — contraste dentro/fuera en RGB en los 4 lados (muestreo pegado al borde por dentro y separado por fuera), color coherente del suelo por fuera, soporte de borde, proporción ID-1 tolerante a la perspectiva (hasta ~34° de inclinación; un A4 no encaja como DNI), polaridad del borde y área.
4. **Refinado de esquinas a resolución completa** — para cada lado se calculan perfiles de escalón de color a lo largo de la normal (banda ±7–18 px), se elige en cada muestra el pico fuerte **más exterior** (texto, foto, MRZ, banda de cabecera quedan por dentro) con el centro de su meseta, y una **RANSAC determinista** + mínimos cuadrados ponderados ajusta la recta del borde. Se hacen 3 pasadas con banda decreciente (13→4→2 px) y se acepta el resultado solo si mejora el alineamiento con los escalones de color (`quadStepScore`). Las direcciones de color salen de la mediana del interior de la tarjeta y del color del suelo de cada lado (muestreo fuera del desenfoque del borde), no de una banda concreta.
5. **Elección por el pie** — cada candidato se calibra como DNI (85,6 × 54 mm) en una ortofoto dinámica de toda la foto y se busca el pie/plantilla con una máscara de fondo local: un pie real mide 11–38 cm. Un folio A4 tomado por DNI daría ~90 cm y se descarta; un recuadro interior daría ~7 cm. Si no hay pie en el encuadre se acepta el mejor candidato solo si su proporción encaja (desviación ≤ 0,12).
6. **Detección en directo** — con el modo tarjeta activo, la cámara analiza una miniatura (~640 px, ~40–90 ms por fotograma en escritorio) cada ~170 ms con la misma maquinaria (bordes, Otsu, crominancia y fondo local, sin Hough ni máscaras adaptativas): al encontrar la tarjeta con confianza alta dibuja su contorno sobre el vídeo y muestra «Tarjeta detectada».
7. **Flujo ágil** — al disparar o cargar una foto: si se detecta la referencia y el pie se mide solo, se va **directo a la medición**; si no, se abre el ajuste con las esquinas detectadas (y aviso) o un cuadrilátero inicial. «Ajustar tarjeta/folio» sigue disponible desde la medición.
8. **Rectificación dinámica** — con las 4 esquinas se proyectan a mm los puntos de la foto y se toma su envolvente ∩ ventana de ±52 cm alrededor de la referencia. La resolución se adapta (2 px/mm por defecto, rebajada para no pasar de ~2,3 MP, subida si el encuadre es muy justo). El resultado es una ortofoto del **plano del suelo de toda la foto** con la referencia a escala exacta y máscara de validez (fuera de la foto = píxel inválido). La regla y la cuadrícula se dibujan en cm; la orientación (vertical/tumbada) se deduce comparando lados y se puede forzar con «Girar 90°».
9. **Segmentación del pie** — *sobre el folio*: color del papel por parches + crominancia/luminancia, cierre, componente mayor y relleno. *En el suelo (cualquier punto de la ortofoto)*: máscara de fondo local del suelo por bloques (mediana por histograma + mediana espacial 7×7 con bordes replicados, robusta al pie grande, a la tarjeta, a vetas de madera y a juntas), desviación por píxel en luminancia (con compensación de sombras) y crominancia, Otsu sobre la desviación y corte al 0,84 (las sombras proyectadas del pie se quedan fuera); componentes válidos con forma de pie (15–36 cm, 4,5–17 cm de ancho, proporción 1,7–6,5, área 35–520 cm²), los que tocan el borde de la foto o la referencia se descartan (pie cortado). Si el color no basta (p. ej. calcetín de color parecido al suelo), segunda pista por siluetas de borde.
10. **Medición** — PCA del contorno, dirección de máxima extensión (±14°), extremos promediados en banda de 0,6 mm, punta = extremo más ancho. Distancia en cm con la escala exacta. Todo arrastrable y con flechas del teclado (1 mm; Mayús, 5 mm).
11. **Talla** — la longitud se mapea a la guía de tallas (por defecto EU/España, punto París; ver `js/sizes.js`).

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

1. **Elige la referencia en Inicio**: «Folio» (A4, Carta o A3) o «Tarjeta o DNI» (sin folio). Con folio, elige si el pie va **sobre el folio** o **al lado del folio**.
2. **Abre la cámara** (o «Usar una foto»), sujeta el móvil paralelo al suelo y encuadra la referencia y el pie completo **juntos, en la posición que quieras** (sirve también la plantilla de un zapato que ya te vaya bien). En modo DNI la cámara dibuja en directo el contorno de la tarjeta cuando la ve («Tarjeta detectada»): apunta y dispara.
3. **Medición directa**: si la tarjeta/DNI (o el folio) se detecta y el pie se mide solo, al disparar o cargar la foto pasas **directo a la medición**. Si no, se abre el ajuste con las 4 esquinas detectadas (lupa incluida).
4. **Revisa la medición**: la ortofoto muestra el plano del suelo a escala real, la regla en cm, la referencia recuadrada y los puntos de talón y punta. Arrastra los puntos si quieres corregir; la talla y la tabla se actualizan al momento.
5. **¿Tienes un zapato que ya te va bien?** Pulsa la tarjeta «¿Tienes un zapato que ya te va bien?» en Inicio, elige la talla que pone dentro del zapato y verás el rango de longitud de pie equivalente.

La app se puede instalar como PWA y funciona sin conexión (service worker).

## Precisión y límites

- **Precisión típica: ±2–5 mm** (≈ media talla) según el tamaño de la referencia en la foto y lo lejos que esté el pie: la homografía extrapola desde el DNI, así que cuanto más grande salga la tarjeta y más cerca esté el pie, más fino sale. Con la detección automática de tarjeta y pie se mide en un toque; si el pie no se segmenta bien (pie cortado, calcetín del mismo color que el suelo, sombra muy fuerte), quedan los puntos manuales.
- **¿Y el LiDAR del iPhone?** No es accesible desde una web: Safari en iOS no expone LiDAR/profundidad ni WebXR. Usar el LiDAR exigiría una app nativa (ARKit / AVFoundation) fuera de una PWA. La referencia física da una escala más precisa que un sensor de profundidad para un objeto plano.
- **Orientación de la referencia**: se deduce comparando los lados; es fiable con el móvil inclinado menos de ~45°. Con inclinaciones mayores usa «Girar 90°» en la pantalla de medición o el selector del ajuste.
- **Pies que sobresalen del folio**: la app lo detecta y avisa. Soluciones: A3, modo «Al lado del folio», tarjeta/DNI junto al pie, o arrastrar la punta hasta el extremo real (la ortofoto incluye margen exterior).
- **Calcetín blanco sobre folio blanco**: no se distingue del papel; usa pie descalzo o calcetín oscuro. En el suelo, un calcetín del color del suelo puede requerir arrastrar talón y punta.
- **Tarjeta/DNI**: se detecta de cualquier color (DNI 3.0 claro, tarjetas oscuras o de color), con texto/foto/hologramas/MRZ dentro, esquinas redondeadas y sobre tarima, moqueta, suelo liso, beige o baldosa con juntas (con la tarjeta tumbada, girada o descentrada). El formato ID-1 (85,6 × 54 mm) es el de cualquier tarjeta bancaria, DNI o carné. Límites conocidos: tarjeta muy pequeña en el encuadre (≈4 % del ancho) sobre baldosa clara con luz muy desigual puede quedar en ~4 px de error de esquina; «Ajustar tarjeta» + lupa lo resuelve; una tarjeta blanca sobre suelo blanco tiene muy poco contraste (funciona con la máscara de fondo local, pero es el caso más justo).
- **Sombra fuerte sobre el pie**: puede sesgar la segmentación automática; arrastra talón y punta hasta los extremos reales o pon el pie fuera de la sombra.
- **Foto de un zapato sin referencia**: no da centímetros. Usa la talla impresa en el zapato (diálogo «zapato que ya te va bien») o mide su plantilla junto a una tarjeta.
- **Pie muy alejado del DNI (más de ~30–40 cm)**: la extrapolación amplifica cualquier error de esquina; la ventana dinámica cubre hasta ±52 cm, pero la precisión se degrada con la distancia. Lo ideal: DNI junto al pie.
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
js/geometry.js          homografía, rectificación bilineal con máscara de validez, hull convexo, Douglas–Peucker, ajuste de rectas, PCA
js/vision.js            referencias (papel A4/Carta/A3 y tarjeta/DNI), detector multi-pista de tarjeta, refinado RANSAC, ortofoto dinámica del suelo, segmentación del pie y medición
js/sizes.js             guía de tallas (editable) y utilidades de formato
js/app.js               cámara, estados de pantalla, arrastre de esquinas/marcadores, lupa, regla en canvas, diálogos, historial
manifest.webmanifest    PWA (instalable, standalone)
sw.js                   caché offline (v6)
serve.js                servidor estático local (Bun)
icons/                  iconos 192/512 PNG + SVG (generados por tools/make_icons.py)
tests/                  test sintético del núcleo + banco de estrés tipo foto real + generador de fotos de muestra
tools/make_icons.py     regenera los iconos PNG (solo zlib/struct de Python)
```

## Pruebas

```bash
bun tests/core.test.mjs      # 11 escenarios sintéticos + guía de tallas (sin navegador)
bun tests/stress.mjs         # 18 escenas tipo foto real de móvil (DNI, folio trampa, colocación dinámica, calcetines, piel)
bun tests/make_samples.mjs   # genera tests/sample-*.png para probar en el navegador
```

`tests/core.test.mjs` proyecta referencias y pies con una **cámara pinhole** realista y comprueba el pipeline completo (11 escenarios): folio A4/A3 con medición 25,2–30,5 cm dentro de ±0,2 cm; folio girado 90°; inclinación fuerte 50°; pie que sobresale; escena sin folio; **DNI 3.0 junto al pie** (esquinas ~1,2–1,7 px en una tarjeta de ~50 px, pie automático 26,6 cm, talla 42); **A4 con el pie al lado** (27 cm automático); **tarjeta azul oscuro** (24,7 cm); **tarjeta naranja tumbada 92°** (27,4 cm, orientación deducida, **vista previa 560 px** con esquinas a < 6 px); pie cortado junto a la tarjeta (no inventa medida); **un folio A4 con pie al lado no se acepta como tarjeta**; sin pie junto al DNI no inventa medida; y la guía de tallas.

`tests/stress.mjs` (+ `tests/synth-real.mjs`) genera 18 escenas tipo **foto de móvil** (1600×1200 → reducción por media de caja como el canvas): DNI anverso (texto denso, foto, chip, holograma, MRZ, esquinas redondeadas) y reverso; tarjetas azul/blanca; suelos tarima, moqueta ruidosa, gris oscuro, beige y baldosa clara con juntas; desenfoque, ruido, luz desigual, viñeteo, brillo especular y banda de sombra; inclinaciones 10–31°; torcido de cámara 35°; **DNI descentrado con el pie al otro lado del encuadre**; calcetín blanco, calcetín negro y piel oscura; trampa A4. Mide el candidato elegido por `chooseCardCandidate`, el error de esquinas y el **pie automático** (longitud real 26,6 cm). Resultado actual: **18 de 18 escenas**; el error de esquinas es 0,65–1,4 px en 14 escenas, 1,9–2,5 px en 3 (baldosa clara, tarjeta blanca sobre baldosa blanca, piel oscura) y 3,2 px en la más justa; longitudes de pie automáticas 26,3–28,3 cm (la mayoría 26,6–27,4). El A4 trampa se rechaza. Tiempos: ~250–650 ms por foto de 1100 px; 80–150 ms por fotograma de vista previa a 560–640 px.

Fotos de muestra (`bun tests/make_samples.mjs`):

| Archivo | Escena | Resultado esperado |
|---|---|---|
| `tests/sample-a4.png` | A4 vertical, pie 26,5 cm | 26,5 cm · talla 42 (automático) |
| `tests/sample-a4-landscape.png` | A4 tumbado (yaw 92°), pie 27,3 cm | 27,3 cm · talla 43 (automático) |
| `tests/sample-card.png` | Sin folio: DNI 3.0 junto al pie, 26,6 cm | directo a medir · ~26,8 cm · talla 42 (todo automático) |
| `tests/sample-card-blue.png` | Sin folio: tarjeta azul oscuro sobre suelo claro, 24,8 cm | directo a medir · ~24,9 cm · talla 39 (todo automático) |
| `tests/sample-beside.png` | A4 con el pie al lado, 27,0 cm | directo a medir · ~27,0 cm · talla 43 (pie detectado solo) |
| `tests/sample-empty.png` | A4 vacío, sin pie | aviso + puntos manuales (24 cm) |
| `tests/sample-nopaper.png` | solo suelo | aviso «no se ha detectado el folio» / «la tarjeta» |

Flujo probado en navegador (Chromium, 390×844 y 320×640): inicio (folio / tarjeta) → foto → medición directa → arrastre de marcadores → guía → diálogo del zapato → cámara en directo (stream sintético) → captura → medición; sin errores de consola ni desbordes horizontales.
