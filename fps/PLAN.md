# Cable Calm FPS — plan (prueba de concepto)

Version en primera persona 3D del juego, en `/fps/` del mismo repo
(`https://fafidesplas.github.io/coolmath-cable-tidy/fps/`). La version 2D de la raiz no cambia
(solo un enlace discreto en su pantalla de titulo). Objetivo: mecanicas y sensaciones, no contenido.

## Estructura

```
fps/index.html          segunda entrada de Vite (multi-pagina, misma base /coolmath-cable-tidy/)
fps/src/sim/            simulacion pura TypeScript, sin Three.js (se testea en Node)
  rope3d.ts             fisica de cuerda 3D (port de src/game.ts)
  levels3d.ts           3 niveles en metros
  game3d.ts             puertos, enchufar, bridas, picking por rayo, puntuacion 0-100
fps/src/view/           Three.js: escena, cables (tubos), enchufes, mano/guante, LEDs, controles
fps/src/main.ts         UI HTML minima, bucle de paso fijo 60 Hz, antes/despues
tests/fps.test.ts       reposo, arrastre, enchufar, bridas, paleta CVD de los niveles 3D
```

Se reutilizan tal cual de la version 2D: `src/palette.ts` (paleta CVD), `src/symbols.ts`
(`drawBadge` y `drawStatusLed` pintan las texturas de etiquetas, simbolos de clavija y LEDs;
`badgeSvg` la leyenda) y `src/audio.ts` (clic de enchufe, bridas, vibracion `navigator.vibrate`).

## Fisica 3D: copiar y adaptar, no extraer

`src/game.ts` mezcla la cuerda con logica 2D (rejilla fija de 720x900, bridas como pines en
el plano, "braids" y el arreglo 2-opt de rizos que solo tienen sentido en proyeccion 2D). Extraerla
obligaria a reestructurar la version 2D y arriesgar sus tests, asi que se porta adaptada a 3D en
`rope3d.ts` (unidades: metros, 60 Hz, 2 subpasos), manteniendo lo que evita el temblor:

- Verlet con amortiguado extra por debajo de una velocidad minima (mata el arrastre lento).
- Distancia con barridos alternos, flexion (i,i+2) e (i,i+4), "tethers" desde nodos fijos y
  `reach` (el cable se tensa, no se estira).
- Colision cable-cable segmento-segmento (rejilla 3D) con friccion estatica/cinetica de contacto;
  sin auto-colision (sin nudos permanentes), igual que en 2D.
- Colisiones con suelo, pared y cajas de los aparatos con friccion de posicion estatica/cinetica.
- Sueno por islas (union-find de contactos y bridas), ancla de reposo con tolerancia que crece
  tras unos segundos sin tocar nada, y despertar por contacto comprobado al final del frame.

Las bridas en 3D no clavan los cables a un punto del espacio: atan los nodos entre si alrededor de
su centroide (el haz puede colgar y moverse).

## Controles

| Accion | Escritorio | Movil |
|---|---|---|
| Mirar | raton (pointer lock) | arrastrar en la mitad derecha |
| Moverse un poco | WASD / flechas | joystick virtual a la izquierda |
| Agarrar / soltar / enchufar | clic | tocar (mitad derecha) |
| Acercar / alejar la mano | rueda | (automatico: la mano se detiene ante superficies) |
| Mano / bridas | 1 / 2 (o T) | botones |
| Encender (fin) | F | boton |

La mano sigue la mira; al acercar una clavija a un puerto hay iman y un anillo con el mismo
indicador de forma que los LEDs (OK = verde brillante con check, mal = rojo oscuro con aspa).
Agarrar una clavija enchufada la saca (sonido "pop").

## Niveles

1. Router domestico: router en la pared, ONT y roseta abajo. Amarillo, azul x2. 1 brida.
2. Panel electrico: magnetotermicos arriba, regleta de bornes abajo. Naranja, negro, blanco x2. 3 bridas.
3. Rack pequeno de datacenter: patch panel y switch. Celeste, blanco, negro, naranja x2. 4 bridas.

Combinaciones de color iguales a niveles 2D ya validados por `test:colors`; `tests/fps.test.ts`
las vuelve a comprobar con el mismo simulador de daltonismo.

## Puntuacion (igual que 2D)

Conexiones 10, cruces 35 (proyeccion frontal sobre la pared; los giros dentro de un haz atado del
mismo color no cuentan), recorridos suaves 25, haces por color 18, acabados 12 (bridas cortadas,
nada en el suelo). Estrellas: 1 = terminado, 2 >= 75, 3 >= 90. Foto antes/despues desde una camara
fija frontal, con deslizador.

## Rendimiento

2 luces (hemisferica + direccional), sin sombras, `MeshLambertMaterial`, pixel ratio <= 1.5,
geometria de los tubos actualizada en sitio y solo para cables despiertos.

## Fuera de alcance (POC)

Herramientas extra de la 2D (velcro, carretes, peine, espiral, etiquetas, polvo, destornillador),
canaletas, tutorial, musica, guardado mas alla de las estrellas.

## Estado (dic 2026)

Hecho: los 3 niveles jugables de principio a fin en escritorio (pointer lock, con alternativa de
arrastrar para mirar si el navegador no lo permite) y movil (joystick + arrastrar + tocar); fisica
3D que reposa (todos los cables duermen en 1-5 s, < 1 ms por frame con todo despierto); iman y
"brazo" que llega al puerto al apuntarlo; bridas (clic para cerrar, otro clic corta la cola, otro la
quita); LEDs por forma; simbolo de la clavija en mano en el aviso de la mira; sonidos y vibracion;
puntuacion y foto antes/despues; enlace a la 2D y desde la 2D.

Pendiente / ideas: herramientas extra de la 2D, canaletas y ganchos, tutorial guiado, sombras de
contacto baratas, sonido ambiente, ajuste fino de la sensibilidad tactil en dispositivos reales.
