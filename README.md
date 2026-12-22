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
| **Folio · al lado del folio** | A4, Carta o A3 | En el suelo, junto al papel | Automático: el pie se segmenta sobre el suelo junto al folio; puntos arrastrables si hace falta |
| **Tarjeta o DNI** (sin folio) | Tarjeta bancaria o DNI (54 × 85,6 mm) | En el suelo, junto a la tarjeta, con el lado largo paralelo al pie (mejor a la izquierda del pie) | **Todo automático**: la app detecta la tarjeta (de cualquier color), la encuadra en directo en la cámara y mide el pie a su lado; sirve el pie o la plantilla de un zapato que ya te vaya bien |
| **Zapato que ya va bien** | La talla impresa dentro del zapato | — | Eliges la talla y la app da el rango de longitud de pie equivalente |

### Por qué hace falta una referencia de tamaño

Una sola cámara no puede saber distancias absolutas: una foto sin un objeto de tamaño conocido solo da proporciones. Por eso la medición siempre usa una referencia métrica en el mismo plano que el pie: un folio, o una tarjeta/DNI (formato ID-1: 85,6 × 54 mm, igual en cualquier banco o DNI español). Para el caso «zapato que ya me va bien», la referencia es la propia etiqueta de talla del zapato: una foto del zapato sin referencia no da centímetros, pero su talla impresa sí es el dato fiable; y si quieres medir, la plantilla del zapato colocada junto a una tarjeta se mide igual que un pie.

## Cómo funciona

1. **Detección del folio** — umbral de Otsu sobre luminancia, componente conexa mayor, envolvente convexa, simplificación Douglas–Peucker a 4 vértices y ajuste de rectas por mínimos cuadrados. Después se refina cada lado a resolución completa cruzando el umbral de luminancia con interpolación subpíxel (error típico < 1 px).
2. **Detección de la tarjeta / DNI** — por las **líneas rectas de su contorno**, sin depender del color ni de que el interior sea liso (un DNI real está lleno de texto, foto, chip, hologramas y bandas):
   - **Mapa de bordes de color**: suavizado 3×3 + Sobel por canal RGB (se queda el canal de mayor gradiente) y supresión de no-máximos → bordes de 1 px con su orientación.
   - **Hough orientado**: cada píxel de borde vota solo por las rectas cuya normal coincide con su gradiente (ventana angular ±4° o ±14° según la pasada), con el cruce 0/π tratado invirtiendo ρ. Así el ruido apenas crea votos y cada lado de la tarjeta —aunque el suelo tenga juntas, vetas o texturas que lo crucen— sale como una recta propia. Cada pico se refina por PCA de los píxeles alineados (con su polaridad) y las líneas muy largas (juntas de baldosa, tablas) tienen un cupo limitado para no acaparar las cortas de la tarjeta.
   - **Tres pasadas**: (1) umbral alto + ventana ancha, para lados de bajo contraste cuyo gradiente varía varios grados por píxel; (2) umbral normal + ventana estrecha; (3) reintento a umbral bajo solo si el mapa de bordes sigue limpio. Pista extra: componente clara de Otsu cuando ninguna tarjeta tiene confianza alta.
   - **Cuadriláteros**: 4 segmentos (dos pares de lados opuestos casi paralelos) → intersecciones → comprobación barata de convexidad, lados, proporción tolerante a la perspectiva (hasta ~30° de inclinación) y área; filtro exprés de soporte de borde; validación completa: soporte de borde en los 4 lados (sin esquinas redondeadas), contraste dentro/fuera en RGB y color coherente del suelo por fuera. Se devuelven todos los candidatos ordenados.
   - **Elección por el pie**: cada candidato se calibra como DNI (85,6 × 54 mm) y se mide el pie/plantilla de al lado; un pie real mide 11–38 cm. Un folio A4 tomado por DNI daría ~90 cm, un recuadro interior del DNI ~7 cm: se descartan y se prueba el siguiente candidato. Si no hay pie en el encuadre se acepta el mejor candidato solo si su proporción encaja (desviación ≤ 0,12).
   - **Refinado de esquinas a resolución completa** (3 pasadas, hasta ±1,5 px): en cada lado se muestrean perfiles RGB normales y se busca un ESCALÓN sostenido (media interior − media exterior en ±1–2,5 px proyectada sobre la dirección de color esperada fuera→dentro), no una línea fina; de los escalones con el sentido del borde se elige el más exterior (texto, foto, banda MRZ quedan por dentro y a menudo con el color invertido). Ajuste robusto de rectas y corte de las consecutivas.
3. **Detección en directo** — con el modo tarjeta activo, la cámara analiza una miniatura (~640 px, ~20–60 ms por fotograma en escritorio) cada ~170 ms: cuando encuentra la tarjeta con confianza alta dibuja su contorno sobre el vídeo y muestra «Tarjeta detectada». Lleva la cuenta solo en la cámara trasera.
4. **Flujo ágil** — al disparar (o cargar una foto) en modo tarjeta: si la tarjeta se detecta con confianza alta y el pie se mide solo (verificado), se salta la pantalla de ajuste y se va **directo a la medición**; si no, se abre el ajuste con las esquinas detectadas (y un aviso para revisarlas) o un cuadrilátero inicial para mover a mano. En la medición, «Ajustar tarjeta» permite corregir las esquinas en cualquier momento.
5. **Homografía y ortofoto** — con las 4 esquinas se calcula la homografía plano→imagen y se rectifica a una ortofoto de **4 px/mm** (3 px/mm en A3; 3 px/mm en folio al lado; 2,5 px/mm en A3 al lado; 4 px/mm en tarjeta), con una regla en cm y cuadrícula de 1 cm dibujadas sobre ella. La perspectiva desaparece: la ortofoto es una vista cenital a escala. La orientación (referencia vertical o tumbada en la foto) se deduce comparando los lados; si la foto tiene mucha inclinación, se corrige con «Girar 90°».
6. **Segmentación del pie** — *sobre el folio*: se estima el color del papel (mediana de 4 parches en las esquinas) y se marca todo píxel con crominancia distinta o mucho más oscuro; cierre morfológico, componente mayor y relleno de huecos. *En el suelo junto a la tarjeta o al folio*: se ajusta un plano de color del suelo por mínimos cuadrados a la propia región (absorbe iluminación y viñeteo), se descartan las sombras escalando la crominancia esperada con la luminancia, y el componente mayor sin tocar el borde (con forma de pie: 15–36 cm de largo, 4,5–17 cm de ancho) se mide igual que sobre el papel. Si no hay una forma clara (pie cortado, calcetín blanco sobre suelo claro…), se usan los puntos manuales por defecto, colocados a la derecha de la tarjeta.
7. **Medición** — eje principal por PCA sobre el contorno, búsqueda de la dirección de máxima extensión (±14°), extremos promediados en una banda de 0,6 mm y comprobación de que la punta es el extremo más ancho (antepié). La distancia se calcula con la escala exacta de la homografía. Todos los puntos son arrastrables y admiten flechas del teclado (1 mm; Mayús, 5 mm).
8. **Talla** — la longitud se mapea a la guía de tallas (por defecto EU/España, punto París; ver `js/sizes.js`).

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

1. **Elige la referencia en Inicio**: «Folio» (A4, Carta o A3) o «Tarjeta o DNI» (sin folio). Con folio, elige también si el pie va **sobre el folio** o **al lado del folio** (útil para pies grandes, hasta ~32 cm, o si no quieres pisar el papel). Con tarjeta/DNI, apoya el pie en el suelo y pon el DNI o una tarjeta a su lado (mejor a la izquierda del pie) con el lado largo paralelo (sirve también la plantilla de un zapato que ya te vaya bien).
2. **Abre la cámara** (o «Usar una foto»), sujeta el móvil paralelo al suelo a unos 80–100 cm y encuadra la referencia y el pie completo. En modo DNI la cámara dibuja **en directo** el contorno de la tarjeta en cuanto la ve («Tarjeta detectada»): apunta, espera al aviso y dispara.
3. **Medición directa en modo DNI**: si la tarjeta se detectó con seguridad, al disparar (o al cargar la foto) pasas **directo a la medición**, sin pantalla de ajuste: la tarjeta, el talón y la punta se colocan solos. Si no, se abre la pantalla de ajuste con las 4 esquinas (lupa incluida) y «Ajustar tarjeta» sigue disponible desde la medición.
4. **Revisa la medición**: la ortofoto muestra la regla en cm, la cuadrícula y los puntos de talón y punta. Arrastra los puntos si quieres corregir; la talla y la tabla se actualizan al momento. El botón «Girar 90°» rehace la ortofoto si la referencia está tumbada.
5. **¿Tienes un zapato que ya te va bien?** Pulsa la tarjeta «¿Tienes un zapato que ya te va bien?» en Inicio, elige la talla que pone dentro del zapato y verás el rango de longitud de pie equivalente.

La app se puede instalar como PWA y funciona sin conexión (service worker).

## Precisión y límites

- **Precisión típica: ±2 mm** (≈ media talla) si la referencia se encaja bien; el error de la medición depende sobre todo de la colocación de las esquinas, no del pie. Con la detección automática de la tarjeta y del pie (modo «Tarjeta o DNI») se mide en un toque; si el pie no se segmenta bien (pie cortado, calcetín blanco sobre suelo claro, suelo muy parecido a la piel), quedan los puntos manuales y la lupa.
- **¿Y el LiDAR del iPhone?** No es accesible desde una web: Safari en iOS no expone LiDAR/depth ni WebXR (a fecha de este README, Safari y Safari iOS no soportan WebXR; Chrome sí en Android, pero sin el módulo de profundidad garantizado en móviles). Usar el LiDAR exigiría una app nativa (ARKit / AVFoundation) fuera de una PWA. La app compensa la falta de profundidad con la referencia física (folio, tarjeta o DNI), que da una escala más precisa que un sensor de profundidad para un objeto plano.
- **Orientación de la referencia**: se deduce comparando los lados; es fiable con el móvil inclinado menos de ~45°. Con inclinaciones mayores (p. ej. foto muy en escorzo) usa el botón **«Girar folio 90°»** en la pantalla de medición o el selector de la pantalla de ajuste.
- **Pies que sobresalen del folio**: la app lo detecta y avisa (los dedos se salen del área segmentada). Solución: A3, modo «Al lado del folio» (hasta ~32 cm), tarjeta/DNI junto al pie, o arrastrar el punto de la punta hasta el extremo real (la ortofoto incluye 20 mm de margen exterior).
- **Calcetín blanco sobre folio blanco**: no se distingue del papel; usa pie descalzo o calcetín oscuro (en los modos manuales da igual el color).
- **Tarjeta/DNI**: se detecta por el contorno recto, de cualquier color (DNI 3.0 claro, tarjetas oscuras o de color), con inclinaciones de hasta ~30°, con texto/foto/hologramas dentro y sobre suelos variados (tarima, moqueta, suelo liso, baldosa clara). El formato ID-1 (85,6 × 54 mm) es el de cualquier tarjeta bancaria, DNI o carné. Caso límite conocido: **baldosa clara con junta pegada al borde de la tarjeta** (contraste mínimo en dos lados y una línea fuerte del suelo confundida con el borde): si no sale directo, «Ajustar tarjeta» + lupa lo resuelve.
- **Sombra fuerte cruzando el pie**: puede sesgar la medición automática del pie junto a la tarjeta (la parte en sombra se segmenta peor); la app lo avisa — arrastra talón y punta hasta los extremos reales o pon el pie fuera de la sombra.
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
bun tests/core.test.mjs      # 11 escenarios sintéticos + guía de tallas (sin navegador)
bun tests/stress.mjs         # 13 escenas tipo foto real de móvil (detector de tarjeta/DNI)
bun tests/make_samples.mjs   # genera tests/sample-*.png para probar en el navegador
```

`tests/core.test.mjs` proyecta referencias y pies con una **cámara pinhole** realista (inclinación, yaw, focal, altura) y comprueba el pipeline completo (11 escenarios): folio A4/A3 con error de esquinas < 1 px y medición 25,2–30,5 cm dentro de ±0,2 cm; folio girado 90°; inclinación fuerte 50° con orientación forzada; pie que sobresale; escena sin folio; **DNI 3.0 (azul muy claro) junto al pie, 26,3 cm** (esquinas ~0,6–1,05 px, pie automático 26,57 cm, talla 42); **tarjeta azul oscuro sobre suelo claro** (24,8 cm); **tarjeta naranja tumbada 92° sobre suelo gris** (27,2 cm, orientación deducida, vista previa 560 px); pie cortado junto a la tarjeta (no inventa medida); **un folio A4 con pie al lado no se acepta como tarjeta** (el pie lo delata); sin pie junto al DNI no inventa medida; y la guía de tallas.

`tests/stress.mjs` (+ `tests/synth-real.mjs`) genera escenas tipo **foto de móvil** (1600×1200 render → reducción por media de caja como el canvas): DNI anverso con texto denso, foto, chip, holograma, MRZ y esquinas redondeadas; DNI reverso con código de barras; tarjetas azul/blanca; suelos de tarima, moqueta ruidosa (ruido 16), gris oscuro, beige y baldosa clara con juntas; desenfoque, ruido, luz desigual, viñeteo, brillo especular y banda de sombra; inclinaciones 10–31° y orientación retrato/tumbada; pie sintético al lado. Mide el candidato elegido por `chooseCardCandidate` y el pie automático. Resultado actual: **12 de 13 escenas** con error de esquinas 0,8–2,4 px y pie automático 26,0–27,1 cm (verdad 26,6); la que falla es la baldosa clara con junta pegada al borde de la tarjeta (caso límite descrito arriba). El A4 trampa se rechaza. Tiempos del detector: ~60–300 ms por foto de 1100 px; ~20–60 ms por fotograma de vista previa a 640 px.

Fotos de muestra (`bun tests/make_samples.mjs`):

| Archivo | Escena | Resultado esperado |
|---|---|---|
| `tests/sample-a4.png` | A4 vertical, pie 26,5 cm | 26,5 cm · talla 42 (automático) |
| `tests/sample-a4-landscape.png` | A4 tumbado (yaw 92°), pie 27,3 cm | 27,3 cm · talla 43 (automático) |
| `tests/sample-card.png` | Sin folio: DNI 3.0 junto al pie, 26,6 cm | directo a medir → 26,7 cm · talla 42 (todo automático) |
| `tests/sample-card-blue.png` | Sin folio: tarjeta azul oscuro sobre suelo claro, 24,8 cm | directo a medir → 24,7 cm · talla 39 (todo automático) |
| `tests/sample-beside.png` | A4 con el pie al lado, 27,0 cm | 26,9–27,0 cm · talla 43 (pie detectado solo) |
| `tests/sample-empty.png` | A4 vacío, sin pie | aviso + puntos manuales (24 cm) |
| `tests/sample-nopaper.png` | solo suelo | aviso «no se ha detectado el folio» / «la tarjeta» |

Flujo probado en navegador (Chromium, 390×844 y 320×640; antes también 768×1024 y 1366×900): inicio (folio / tarjeta) → foto → ajuste automático → medición → arrastre de marcadores → giro de folio → guía → diálogo del zapato → cámara en directo (stream sintético) → captura → medición; sin errores de consola, sin desbordes horizontales y con contraste y nombres accesibles correctos. En modo DNI: subir la foto del DNI va **directo a la pantalla de medición** (328 ms) con 26,6 cm · talla 42; la tarjeta azul oscuro va directo con 24,7 cm · talla 39; con el folio tumbado o fotos sin tarjeta se abre el ajuste con aviso. Con la cámara simulada en modo DNI: el contorno se dibuja en directo sobre el vídeo (aviso «Tarjeta detectada»), el disparo va directo a medir (26,7 cm · talla 42) y el botón atrás vuelve a inicio; en modo folio no se dibuja nada en directo y el disparo sigue pasando por el ajuste.

## Privacidad

No hay servidor ni analítica: las fotos y los cálculos se quedan en el navegador. El service worker solo cachea los archivos estáticos de la propia app.
