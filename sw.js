/* ============================================================
   Savart — Service Worker
   Caches the app shell for offline use.
   Audio blobs are cached in IndexedDB (by the app), NOT here.
   ============================================================
   Strategy:
   - App shell files (HTML, CSS, JS, fonts): Cache First
   - Drive API requests: Network Only (needs auth token)
   - Google Fonts: Cache First (CDN)
   ============================================================ */

const APP_VERSION  = '3.5.782';
const CACHE_NAME   = `savart-shell-v${APP_VERSION}`; // 3.5.782 — EQ › Ajustes personalizados: los presets guardados se muestran en orden alfabético (sin distinguir acentos ni mayúsculas; números en orden natural: Rock 2 antes que Rock 10). Solo cambia la vista; el orden guardado y la sincronización no cambian. 3.5.781 — Tema Aura: EQ, Velocidad, Temporizador, Grabar emisora y Precisión usan exactamente el mismo vidrio (el EQ quedaba plano y más transparente porque una regla base lo fijaba; en móvil Velocidad y Temporizador habían perdido el borde de luz al centrarse). 3.5.780 — Tema Aura: en los interruptores encendidos la perilla usa el color de contraste del acento (oscura con acentos claros, blanca con acentos oscuros) y lleva una sombra suave; antes era siempre blanca y con fondos de acento claro casi no se veía. Classic sin cambios. 3.5.779 — EQ › Precisión: siempre se ven 5 barras, también en los extremos (al tocar 32 Hz o 20 kHz la ventana muestra las 5 primeras / últimas y la elegida queda resaltada a un lado; antes quedaban 3 barras y espacio vacío). Botón Listo/Done: el texto usa el color de contraste del acento (con acentos claros de Aura ya no queda blanco sobre gris claro). 3.5.778 — EQ › Precisión: las 5 barras grandes y las del EQ completo (arriba) se llenan desde la base, como el EQ (−12 dB vacía, +12 dB llena), en vez de crecer desde el 0 del medio; queda una marca fina en 0 dB. 3.5.777 — EQ › Precisión: con el modo activo las barras del EQ se arrastran normal y solo un toque (sin arrastrar) abre la ventana; en la ventana, tocar una barra vecina solo la elige (ya no desplaza la vista: se desplaza deslizando con el dedo o con ‹ ›); el EQ completo pasa arriba y en barras más altas (la mano no lo tapa). Móvil: Velocidad, Temporizador, Grabar emisora y Precisión salen centrados con margen a los lados, como el EQ. 3.5.776 — Botón Atrás del sistema (Android / navegador): primero cierra las ventanas abiertas, de la más alta a la más baja — Precisión del EQ, ventanas propias (guardar preset, color del bot…), Velocidad, Temporizador, Grabar emisora, EQ, Estadísticas, Acerca de, Letra y el panel del asistente IA (detiene el micrófono). Antes cerraba el reproductor con la ventana todavía encima. 3.5.775 — Bot IA por voz, español + inglés mezclados ('pon black hole de Arjona'): (1) el reconocimiento usa español latino (es-US) en vez de es-ES y pide 5 interpretaciones; (2) se avisa a Gemini que la consulta fue dictada y se le mandan las interpretaciones para que reconstruya títulos / artistas en inglés escritos como suenan; (3) si el título aún no aparece por texto, se compara por sonido contra las canciones (o carpetas de álbum) de ese artista en tu biblioteca y se elige la que suena igual ('entendí …'). Requiere redesplegar el Worker. 3.5.774 — EQ (móvil): nuevo interruptor 'Precisión' en la fila del Normalizador. Activo: tocar una barra abre una ventana con 5 barras grandes (la tocada al centro); arrastre vertical = ganancia (unos 15 px por dB, tocar no salta el valor), arrastre horizontal = correr a las bandas siguientes/anteriores, tocar una vecina la pasa al centro; abajo, la curva del EQ completo marca las 5 visibles y la elegida (tocarla o arrastrarla salta a esa banda); ‹ ›, − / + de 1 dB, 0 dB, Listo. Por dispositivo; en escritorio no aparece. 3.5.773 — Bot IA: (1) entiende álbumes — 'álbum Plástico de Los Calzones Rotos' busca la carpeta del álbum (el artista en la ruta ayuda; también subcarpetas CD1/CD2) y la pone en orden, sin mezclar; si no hay carpeta, usa el álbum de las etiquetas escaneadas. (2) Playlist desde la cola: 'crea una playlist Metallica con las canciones de la cola', 'guarda la cola como playlist X', 'agrega la cola a la playlist X' (local, sin Gemini; también en inglés). Requiere redesplegar el Worker (intents album y queue_playlist). 3.5.772 — Tema Aura (escritorio): las filas de Examinar con 12 px de separación arriba (antes 4), igual que a los lados. 3.5.771 — MP3 viejos sin ID3v2: se lee la etiqueta ID3v1 del final del archivo (título, artista, álbum, año; solo rellena lo que falta) y, si la canción no tiene portada propia, se usa la imagen suelta de su carpeta (se descarga una vez, se achica y queda guardada en el dispositivo, evitando contraportadas 'back'). Antes esa imagen solo se veía mientras sonaba la canción. Aplica también a canciones ya escaneadas antes. 3.5.770 — Escaneo ligero (Inicio y Examinar): si el archivo no trae ninguna etiqueta legible, ya no se borran el nombre limpio, el álbum ni la portada que ya tenía (antes las tarjetas pasaban a mostrar el nombre crudo del archivo). 3.5.769 — Fix portadas: el escaneo ligero de Inicio borraba la portada guardada de una canción cuando la lectura parcial del archivo no la encontraba (Historial la seguía mostrando desde la memoria de la sesión, Inicio no); ahora la conserva y la pinta. Inicio también muestra al instante la portada ya leída en la sesión. El escaneo ligero de Examinar baja la etiqueta ID3 completa cuando es más grande que lo descargado (antes esas portadas solo aparecían al reproducir). 3.5.768 — Tema Aura (escritorio): las filas de Examinar (carpeta y resultados de búsqueda) con margen a los lados, alineadas con el buscador. 3.5.767 — Ajustes › Actualizar biblioteca y Escanear carpeta usan el índice local: ya no listan Drive carpeta por carpeta (antes cientos o miles de consultas y una pausa por carpeta); se trae lo último de Drive con una sola consulta de cambios y se recorre todo en el dispositivo. Mismo resultado en la biblioteca; sin índice listo funciona como antes. 3.5.766 — Bienvenida: el cuadro con la onda y el título se reemplazan por el logo del menú lateral (onda + Savart en una línea), en el mismo espacio; la tarjeta mantiene su tamaño. 3.5.765 — Fix: con Velocidad abierta se podía tocar Temporizador y EQ y quedaban las tres ventanas apiladas (y cerrar y reabrir rápido dejaba una ventana vieja); ahora Velocidad, Temporizador, Grabar emisora y EQ son excluyentes: abrir una cierra las demás. 3.5.764 — Explorar (escritorio): la ruta (MSK › FLAC-HQ ›) sube a la fila de 'ÁLBUM · 2 elementos', a su derecha; el encabezado queda otra fila más bajo. En móvil no cambia. 3.5.763 — Explorar (escritorio): Rescan y la leyenda (Rescaneada / Ajuste manual) suben a la fila del título, a la derecha del orden; la leyenda empuja los botones. En móvil siguen junto al chip y la cantidad. 3.5.762 — Escritorio: la ventana Grabar emisora también sale centrada; logo Savart del menú lateral un poco más grande y centrado en la columna. 3.5.761 — Escritorio: las ventanas de Velocidad y Temporizador salen centradas en el área principal, como el EQ. Velocidad: botón 'Restablecer' (vuelve a 1.00×). Letra: centrada y tamaño máximo mayor (56 px, antes 26) con saltos más grandes en los tamaños altos. 3.5.760 — Cola: entra y sale por encima del reproductor sin que este desaparezca de golpe — el reproductor queda debajo y se desvanece mientras la cola sube, y reaparece mientras baja (móvil y escritorio; en escritorio el mini reproductor de abajo también entra y sale animado). 3.5.759 — Explorar: encabezado más bajo — 'Atrás' pasa a la izquierda del ícono de carpeta y el orden (A–Z) arriba a la derecha; Rescan y la leyenda comparten fila con el chip y la cantidad. En móvil, Atrás es solo la flecha y el orden solo el ícono. 3.5.758 — Menú: 'Escanear y editar' pasa a 'Escanear Editar' (entra en una sola línea en el menú lateral). 3.5.757 — Rendimiento con bibliotecas grandes (el índice respondía al instante pero la búsqueda tardaba ~4 s): la metadata de la biblioteca ya no se relee de IndexedDB en cada búsqueda (se conserva en memoria y se refresca por detrás); los resultados del índice se pintan primero y el contexto de etiquetas se suma después; la caché de metadata ya no se tira en cada escritura de una canción, ni al abrir carpetas sin cambios, ni en cada sincronización; abrir una carpeta ya no espera el refresco de colecciones; las portadas de los resultados se procesan por tandas y se cortan al cambiar de búsqueda. 3.5.756 — Ajustes: el estado del índice de búsqueda (elementos y última actualización) se ve debajo del título, también en escritorio. 3.5.755 — Reproductor: a veces al abrirlo no mostraba la portada ni el artista (el mini-player sí). Pasaba con MP3 sin etiquetas: al terminar de descargar se re-leía el archivo y se perdían los datos de la biblioteca; ahora se conservan. 3.5.754 — Explorar y buscar más rápido: (1) las carpetas ya visitadas se pintan al instante desde la copia local y Drive se revisa por detrás (solo se repinta si algo cambió); (2) índice local de todo el Drive (carpetas + audio) guardado en el dispositivo: se construye una vez en segundo plano y luego solo pide a Drive lo que cambió; con él la búsqueda es local e instantánea (sin acentos, varias palabras, también por carpeta/artista), el asistente IA y 'reproducir carpeta' no esperan a Drive; (3) repetir una búsqueda o volver atrás desde una carpeta abierta en los resultados regresa a esos resultados sin buscar de nuevo. Ajustes > Biblioteca > 'Índice de búsqueda' muestra el estado y permite reconstruirlo. 3.5.753 — Tema Aura: desenfoque del fondo más suave (8 px en vez de 14). 3.5.752 — Tema Aura (prueba): las fotos de fondo se ven desenfocadas (blur), también en el reproductor del móvil. 3.5.751 — Tema Aura: las ventanas de Ajustes usan el mismo vidrio que las filas de canciones. 3.5.750 — Tema Aura: el encabezado de álbum / colección (Examinar y Biblioteca) lleva vidrio debajo de la portada difuminada. 3.5.749 — Tema Aura: las listas de canciones ya no llevan una tarjeta por fila; las filas seguidas forman un solo panel de vidrio con líneas finas entre filas (Examinar, Biblioteca, Historial, Más reproducidas). 3.5.748 — Tema Aura: filas de Examinar, Biblioteca (canciones y playlists), Historial y Más reproducidas como pastillas de vidrio oscuro legibles sobre cualquier fondo; barra de pestañas de Biblioteca en vidrio; en las cards de álbum el año/formato y la cantidad de canciones también llevan margen. 3.5.747 — Tema Aura: ajuste 'Vidrio' (Claro, Ligero, Medio, Espeso, Denso); menú, encabezados y reproductor van un nivel más arriba para diferenciarse; el texto de las cards de Inicio tiene un pequeño margen izquierdo. 3.5.746 — Tema Aura: base de vidrio detrás de cada card de playlist / canción reciente (borde mínimo alrededor de la portada) y de cada fila de Más reproducidas; nada cambia de lugar. Classic sin cambios. 3.5.745 — Tema Aura: fondos nuevos (18 fotos oscuras: dunas, follaje, agua, humo, cielos nocturnos) + 5 que se conservan (Mar de nubes, Amanecer, Cumbres, Atardecer, Aurora); los demás se quitaron. 3.5.744 — Tema Aura: en Ajustes > Apariencia se elige entre Classic (con color de acento) y Aura (vidrio sobre una foto de fondo, 21 fondos en backgrounds/; el acento sale de la foto). Solo cambia la apariencia, nada se mueve de lugar. 3.5.743 — Bot IA: 'agrega / llena la cola / sin detener' suma las canciones al final del queue y lo que suena sigue (antes 'canciones de X' reemplazaba el queue y saltaba a ellas). 3.5.742 — Guardar preset de EQ: modal propio de Savart en vez del prompt del navegador. 3.5.741 — Carga inicial: el toast 'Cargando datos de la nube' pasa a franja superior de lado a lado que empuja la app; barra de progreso pegada al borde inferior. 3.5.740 — Portadas: canciones re-escaneadas en otro dispositivo (llegan sin portada local) ahora buscan su portada incrustada; las que ya tienen portada guardada se pintan al instante. 3.5.739 — Chips del reproductor: el peso ya no queda en 3.0 MB con el arranque rapido; kbps aunque la etiqueta ID3 sea grande o el archivo no lo declare. 3.5.738 — Biblioteca: metadata en memoria hasta la proxima escritura (antes se leian todas las canciones en cada pantalla); Atras desde un album abierto en un artista vuelve al artista. 3.5.737 — Aviso del ZIP: '200 MB' en vez de '200.0 MB'. 3.5.736 — Login: evita 'Error 400 scopes that cannot be requested together' (drive.file + youtube.readonly) forzando include_granted_scopes=false. 3.5.735 — Auditoria: precache archivo por archivo; cola compartida mas liviana; modo video con menos trabajo por cuadro y hover solo sobre el video; ZIP limitado a 200 MB con aviso; EQ/boton de video correctos en respaldo MP3; texto 'cancel' corregido. 3.5.734 — Modo video: sin el recuadro negro de la portada detras del video. 3.5.733 — Chip de calidad: solo la resolucion (p. ej. 144p), sin 'Video'. 3.5.732 — Chip con la calidad de video de YouTube (144p, 240p…) junto a tipo/kbps en canciones de Soundrop. 3.5.731 — EQ deshabilitado (atenuado + toast) en canciones de Soundrop, como en las emisoras. 3.5.730 — Video de YouTube: abrir velocidad/temporizador (u otras hojas fuera del reproductor) ya no lo pasa a imagen. 3.5.729 — Boton imagen/video junto al chip SD (a su izquierda), ambos abajo a la derecha de la portada y del video. 3.5.728 — Video de YouTube: boton imagen/video abajo a la izquierda y chip SD abajo a la derecha (en la portada y siguiendo las esquinas del video). 3.5.727 — Video de YouTube: siempre al mayor tamano (se quita el boton de modo); boton imagen/video abajo a la derecha y chip SD abajo a la izquierda, siguiendo las esquinas del video. 3.5.726 — Video de YouTube: por defecto ocupa el mayor tamano posible (ancho completo del reproductor, alto de todo el panel de la portada). 3.5.725 — Video de YouTube: el modo recorte pasa a 'Ancho completo' (16:9 sin recortar, de borde a borde del reproductor). 3.5.724 — Video de YouTube: el bot IA encima de la portada ya no lo cambia a miniatura (deteccion de tapado con 5 puntos). 3.5.723 — Video de YouTube: botones y chip SD se ocultan; aparecen al tocar la portada (o hover en escritorio) y se desvanecen. En miniatura quedan fijos. 3.5.722 — Video de YouTube: boton para recortar al tamano de la portada o volver al tamano original; botones y chip SD siempre visibles sobre el video. 3.5.721 — Video de YouTube: completo (16:9, franjas negras arriba/abajo, sin recorte lateral); boton sobre la portada abajo a la izquierda en linea con el chip SD. 3.5.720 — Reproductor: boton Video/Miniatura junto a LETRA en pistas de YouTube; el video se muestra sobre la portada a la misma resolucion (transform, sin subir calidad). 3.5.719 — Bot: se quita el color negro de la paleta. 3.5.718 — Bot: se quita el color personalizado (solo paleta + predeterminado). 3.5.717 — Bot: ojos siempre negros salvo cuerpo negro; en 'Color y forma' la vista previa de Predeterminado ya no hereda el color guardado. 3.5.716 — Bot: se quita la forma 'Gota/Drop' (quien la tenia vuelve a Bolita). 3.5.715 — Bot: 13 formas a elegir (bolita, nube, cuadrado, estrella, trebol, corazon, flor, gota, capsula, triangulo, casita, chispa, hexagono); ajuste 'Color y forma'. 3.5.714 — Queue compartido: al abrir la app se retoma la cola y la posicion del ultimo dispositivo (savart_queue.json, solo al abrir, nunca interrumpe lo que suena). 3.5.713 — Carpetas: opcion 'Descargar ZIP' en el menu (canciones directas de la carpeta, ZIP sin compresion, progreso y Cancelar). 3.5.712 — Estado del bot: 'Pensando/Thinking' pasa a 'Trabajando/Working' y sin la estrellita. 3.5.711 — Gestos poco frecuentes del bot (mirar abajo/arriba, sorpresa, enojo, tristeza) salen mas seguido. 3.5.710 — Ojos del bot un poco mas juntos. 3.5.709 — Autocorreccion de cache: si index.html y app.js quedan de versiones distintas (mezcla del CDN guardada por el service worker) se vacia la cache y se recarga una vez. 3.5.708 — Ajustes del bot: 'Color del bot' (predeterminado = acento, 11 colores o personalizado) con modal de vista previa (el personaje hace gestos al azar) y Aceptar/Cancelar; por dispositivo. 3.5.707 — Bot IA: nuevo personaje 'bolita' (SVG animado, color de acento) con gestos al azar; al tocarlo se pone feliz y abre la ventana; mira hacia la ventana (abajo/arriba) mientras se escribe; pensando = mira de lado a lado. 3.5.706 — Bot IA: microfono sin hueco (feedback inmediato 'Preparando microfono', no repide permiso si ya esta concedido, 'Habla ahora' cuando el audio realmente captura) + barritas tipo EQ que se mueven al detectar voz; las bolitas de pensando ya no se apagan con reducir movimiento (no se movian en el movil). 3.5.705 — Bot IA: exitos de genero/epoca suman, tras los titulos exactos, canciones de tu biblioteca de los mismos artistas de la lista (max 5 por artista, 60 en total, intercaladas, sin repetir). 3.5.704 — Bot IA: exitos de genero/epoca piden 60 canciones a Gemini (artista 40, max 100) para cruzar con mas de tu biblioteca; busqueda en YouTube limitada a 20 por cuota. Requiere redesplegar el Worker. 3.5.703 — Ajustes del bot: 'Idioma del bot' (Automatico / Espanol / English) que controla reconocimiento de voz, voz hablada, mensajes y placeholder, independiente del idioma de la app. 3.5.702 — Bot IA bilingue (todos los mensajes, botones Si/No, voz y reconocimiento siguen el idioma de la app; comandos tambien en ingles) y estado 'pensando': cuadro de texto en gris/solo lectura + bolitas animadas. 3.5.701 — Bot IA: segunda revision del queue en 'solo un artista': verifica cada cancion contra el artista pedido (nombre, etiqueta de artista, carpetas; en YouTube artista/canal) y descarta las de otro artista con nombre parecido (ej. Peter Gabriel al pedir Ana Gabriel). 3.5.700 — Ajustes del bot: nuevo interruptor 'Micrófono al tocar el bot' (activado: escucha al tocar; desactivado: solo con el boton de microfono dentro del panel). 3.5.699 — Bot IA: se quitan los botones de sugerencias (mas movidas, sin baladas, otra tanda, guardar como playlist). 3.5.698 — Bot IA: el permiso del microfono se pide primero y se espera la respuesta antes de escuchar; distingue 'sin permiso' de 'navegador sin reconocimiento de voz' (Brave) con mensaje claro y cae al texto. 3.5.697 — Bot IA: comandos locales sin Gemini (siguiente, anterior, pausa, volumen, temporizador de apagado, aleatorio, borrar cola, ecualizador), contexto de lo que suena (quien canta, mas como esta, otra del mismo album, agregar a playlist/favoritos) y botones de sugerencias tras cada respuesta (mas movidas, sin baladas, otra tanda, guardar como playlist). Respaldo: _backups/pre-3.5.697-bot-commands. // 3.5.696 — Bot IA: sintoniza emisoras de radio por nombre, frecuencia o genero (ej. sintoniza la 103, pon Radio Columbia, una emisora de jazz) usando el catalogo local, sin cuota; ofrece alternativas parecidas. Respaldo: _backups/pre-3.5.696-bot-radio. // 3.5.695 — Bot IA: al tocar el bot se activa el microfono (se envia solo al terminar de hablar; si no hay mic/permiso cae a texto), responde en voz alta cuando le hablas por voz (voz del sistema, sin cuota) y baja la musica mientras escucha/habla. Nuevo apartado en Ajustes > Asistente IA: activar el bot, respuestas habladas, comandos de voz. Respaldo: _backups/pre-3.5.695-bot-voice. // 3.5.694 — Bot IA: los exitos por genero/epoca/anio (ej. salsa de los 90) se buscan primero en tu biblioteca y lo que falta se ofrece en YouTube con Si/No; YouTube directo solo si lo pides (yt, ye te, youtube, internet, la web, soundrop). Respaldo: _backups/pre-3.5.694-hits-library. // 3.5.693 — Bot IA: exitos de un artista (ej. exitos de Shakira) -> el Worker los busca en la web, la app los empareja en tu biblioteca (metadatos locales y Drive) y los carga al queue en orden de popularidad sin repetir; ofrece buscar en YouTube las que falten. Interruptor AI_HITS_ENABLED; respaldo en _backups/pre-3.5.693-artist-hits. // 3.5.692 — Fix: una cancion/carpeta fijada que desfijabas volvia a aparecer al recargar (el snapshot remoto la resucitaba). Ahora el unpin deja una lapida que viaja por sync y se envia de inmediato. // 3.5.691 — Bot IA: pide exitos actuales (ej. reggaeton 2026) -> el Worker los busca en la web (Gemini), la app los busca en YouTube y los agrega al queue sin repetir. Interruptor AI_HITS_ENABLED; respaldo en _backups/pre-3.5.691-hits. // 3.5.690 — Fix mosaico de playlists en Biblioteca: ya no repite portadas (resolucion unica sin duplicados por cancion/URL y preferencia por albumes distintos). // 3.5.689 — Discogs: ya no cuenta el error 429 (limite de peticiones) como fallo; pausa y reintenta, enfria 60 s y guarda en cache local las busquedas. // 3.5.688 — Fix buscador: "arjona se fue" no daba resultados porque se comparaba solo contra el nombre del archivo ("Se Fue.mp3") y el artista esta en la carpeta/metadata. Ahora cada palabra puede coincidir con nombre, artista, album o carpetas padre; se consultan tambien sub-frases ("se fue") en Drive; se suman canciones de la biblioteca local que Drive no devolvio; y la busqueda offline ya no exige la frase completa contigua | 3.5.687 — EQ: en las filas de Normalizer y Live Gain el nombre va arriba del toggle y el valor del Normalizer debajo del toggle; Live Gain se mueve al margen derecho de la ventana (se elimina el separador |) | 3.5.686 — EQ: los presets personalizados se sincronizan entre dispositivos del mismo login mezclando POR PRESET (antes la lista completa del dispositivo con el reloj mas nuevo pisaba a las demas, y mover un slider en un equipo desactualizado perdia presets): cada preset lleva updatedAt, los borrados viajan como tombstones (60 dias) y borrar el ultimo preset tambien se propaga; ademas guardar el EQ ya no borra la carpeta raiz sincronizada | 3.5.685 — EQ: en las tarjetas de "Mis presets" el nombre y la papelera pasan debajo de las barras (que ahora son mas altas, 34 px) y las barras son grises | 3.5.684 — EQ: las barras de las tarjetas de "Mis presets" nacen del borde inferior de la tarjeta (1.5 px de margen) y crecen con la ganancia (-12 dB minima, +12 dB altura completa), en lugar de partir de una linea central | 3.5.683 — EQ: texto y borde de los botones "Guardar actual" / "Agrupar barras" y de la barra que despliega "Ajustes personalizados" pasan a un gris mas claro (mejor contraste) | 3.5.682 — Fix EQ: con la ventana o el movil poco alto, la lista de "Ajustes personalizados" quedaba cortada sin forma de llegar a los ultimos presets. Ahora el cajon de presets cede altura y hace scroll interno; en pantallas muy bajas (p. ej. horizontal) la tarjeta entera hace scroll con el encabezado fijo | 3.5.681 — EQ: las tarjetas de "Mis presets" dibujan una barra por banda (desde la linea de 0 dB; positivas arriba, negativas abajo mas tenues) en lugar de la linea curva | 3.5.680 — EQ: se elimina la representacion grafica de la curva (linea azul) de la ventana del ecualizador | 3.5.679 — EQ: al guardar un preset el nombre sugerido es el del preset cargado (de fabrica o propio, aunque despues se hayan movido los sliders); si se conserva el mismo nombre de un preset propio se sobrescribe en el sitio (aviso "actualizado"), y si se cambia se crea uno nuevo | 3.5.678 — Uso sin internet: en el login aparece "Entrar sin conexion" cuando ya hubo sesion y de verdad no hay red (se comprueba con una peticion al Worker, porque navigator.onLine devuelve true con WiFi sin salida o datos sin senal) — entra directo a la musica cacheada; js/radio-stations.js pasa a la precache del service worker (era el unico script que faltaba); Bot IA: los botones de microfono y enviar crecen de 28 a 36 px | 3.5.677 — Fix PWA: la app se "reiniciaba" sola al desbloquear el celular con musica sonando. Al publicarse una version nueva se armaba una recarga automatica que esperaba a que la musica parara; con la pantalla bloqueada el temporizador se congela y disparaba justo al volver a la app. Ahora solo se recarga sola si la app esta visible y en silencio; si no, queda el aviso "Nueva version disponible" (persistente) y la recarga la decide el usuario | 3.5.676 — Fix: el mini reproductor móvil mostraba los botones 15/30 seg también con canciones de Drive (una regla con ID los forzaba a display:flex); ahora solo aparecen cuando suena una emisora de radio | 3.5.675 — Bot IA: el personaje flotante ya no se muestra en la pantalla de login; aparece (con fade-in) apenas se muestra el Home | 3.5.674 — Bot IA: si Drive no tiene nada, pregunta "¿La busco en Soundrop?" con botones Sí / No (no aplica a carpetas); "Sí" reutiliza la interpretación sin otra llamada a Gemini. En Soundrop, una canción puntual se busca primero como "artista + título" | 3.5.673 — Bot IA: memoria corta de sesión — la app manda al worker las últimas 3 consultas interpretadas (history, caduca a los 15 min) para que "pon más de eso" / "sin baladas" funcionen | 3.5.672 — Radio Emisoras: se puede renombrar una grabación (3 puntos › Renombrar): cambia el nombre del archivo en Drive y guarda el título en appProperties (rec_title); la fila muestra el título y pasa la fecha a la línea secundaria | 3.5.671 — Radio Emisoras: nueva pestaña "Grabaciones" (entre Favoritas y Borradas) con la lista de grabaciones de Drive › Grabaciones de radio (reproducir / eliminar a la papelera de Drive); el 3 puntos de una emisora que ya grabó muestra "Ver grabaciones", que abre la pestaña filtrada por esa emisora (chip con ✕ para quitar el filtro). La emisora/fecha/duración viajan en appProperties del archivo → funciona entre dispositivos | 3.5.670 — Radio Emisoras: botón Grabar en el reproductor expandido (solo emisoras con buffer DVR). Al pulsarlo se elige "Desde ahora" o "Desde que sintonicé" (log de chunks crudos, tope ~24 MB); al detener se sube a Drive › "Grabaciones de radio" (mp3/aac sin recodificar), con respaldo de descarga si falla; cambiar de emisora cierra y sube la grabación activa | 3.5.669 — Radio Emisoras: tiempos de la barra de progreso con DVR — izquierda = tiempo avanzado dentro del buffer (positivo), derecha = tamaño del buffer acumulado (crece hasta ~5 min) | 3.5.668 — Fix Radio Emisoras: bucle de corte + recarga cada ~3 s en emisoras cuyo stream cae a los pocos segundos de conectar por el buffer DVR (p. ej. Azul 99.9); si el DVR cae antes de 30 s se desactiva para esa emisora (24 h) y reconecta con audio plano | 3.5.667 — Radio Emisoras: shuffle/repeat se ocultan en el reproductor expandido durante radio (no aplican) y el botón play/pausa ya no se deforma a óvalo (flex-shrink:0; los botones de seek ceden espacio) | 3.5.666 — Radio Emisoras: los botones de 15/30 seg llevan un pequeño − (retroceder) o + (adelantar) delante del número | 3.5.665 — Fix: la card de "Recent songs" a veces quedaba sin portada aunque el reproductor ya la mostraba (renders del Home solapados: uno con datos viejos pisaba al nuevo; ahora el render viejo se descarta, la canción en reproducción pinta su portada del player en su card, y el prefetch relee la DB / usa la URL de la caché de sesión cuando la card está vacía) | 3.5.664 — Radio Emisoras: la barra de progreso principal (reproductor expandido y mini-player de escritorio) ahora también puede rebobinar/adelantar dentro del buffer DVR retenido, arrastrando o haciendo click — no solo con los botones de 15s/30s — mostrando "-M:SS" detrás de vivo mientras se arrastra; sin DVR disponible para la emisora, se queda igual que antes (barra fija, no interactiva)

/* Base path — auto-detected from sw.js location.
   localhost:8080  → ''
   erkdevcr.github.io/savart → '/savart'            */
const BASE = self.location.pathname.replace('/sw.js', '').replace(/\/$/, '');

/* Files to precache on install */
const SHELL_FILES = [
  `${BASE}/`,
  `${BASE}/index.html`,
  `${BASE}/styles.css`,
  `${BASE}/js/config.js`,
  `${BASE}/js/auth.js`,
  `${BASE}/js/drive.js`,
  `${BASE}/js/db.js`,
  `${BASE}/js/sync.js`,
  `${BASE}/js/player.js`,
  `${BASE}/js/icy-metadata.js`,
  `${BASE}/js/radio-dvr.js`,
  `${BASE}/js/radio-stations.js`,   // v3.5.678: era el unico script fuera de la precache
  `${BASE}/js/meta.js`,
  `${BASE}/js/lastfm.js`,
  `${BASE}/js/audd.js`,
  `${BASE}/js/musicbrainz.js`,
  `${BASE}/js/discogs.js`,
  `${BASE}/js/lyrics.js`,
  `${BASE}/js/soundrop.js`,
  `${BASE}/js/yt-auth.js`,
  `${BASE}/js/yt-playlists.js`,
  `${BASE}/js/ui.js`,
  `${BASE}/js/app.js`,
  `${BASE}/js/bg.js`,
  `${BASE}/manifest.json`,
  `${BASE}/icons/icon-192.png`,
  `${BASE}/icons/icon-512.png`,
  `${BASE}/icons/icon-512-maskable.png`,
  `${BASE}/icon-preview.svg`,
  `${BASE}/images/bg1.webp`,
];

/* ── Install ─────────────────────────────────────────────── */

self.addEventListener('install', (event) => {
  console.log('[SW] Installing v' + APP_VERSION);
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // v3.5.641 (audit M1): { cache: 'reload' } fuerza a bypassear la caché
      // HTTP del navegador (GitHub Pages sirve con max-age=600) — sin esto,
      // dos deploys dentro de la misma ventana de 10 min podían dejar que el
      // SW instalara JS viejo bajo el nombre de caché nuevo.
      // v3.5.735: archivo por archivo. cache.addAll es "todo o nada": si faltaba UNO
      // (manifest, un ícono…) no se guardaba NINGUNO y el shell quedaba sin precache.
      return Promise.allSettled(SHELL_FILES.map(u => cache.add(new Request(u, { cache: 'reload' })))).then((rs) => {
        const bad = SHELL_FILES.filter((_, i) => rs[i].status === 'rejected');
        if (bad.length) console.warn('[SW] Precache: no se pudieron guardar', bad);
      });
    }).then(() => self.skipWaiting())
  );
});

/* ── Activate ────────────────────────────────────────────── */

self.addEventListener('activate', (event) => {
  console.log('[SW] Activating v' + APP_VERSION);
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        // Preservar 'savart-fonts': las fuentes no cambian entre versiones del shell;
        // borrarlas obligaba a re-descargarlas tras cada update y rompía su uso offline.
        keys.filter(key => key !== CACHE_NAME && key !== 'savart-fonts' && key !== 'savart-bgs').map(key => {
          console.log('[SW] Deleting old cache:', key);
          return caches.delete(key);
        })
      );
    }).then(() => self.clients.claim())
  );
});

/* ── Fetch ───────────────────────────────────────────────── */

self.addEventListener('fetch', (event) => {
  // Cache API only supports GET — let all other methods go straight to network
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // v3.5.641 (audit B1): la regla de fuentes va ANTES que la de googleapis —
  // 'fonts.googleapis.com' también matchea 'googleapis.com', así que si esa
  // regla corría primero (como antes) el CSS de Google Fonts jamás llegaba a
  // 'savart-fonts' (solo los .woff2 de fonts.gstatic.com sí). Sin el CSS
  // cacheado, las fuentes offline dependían de la caché HTTP de 1 día.

  // Google Fonts: Cache First
  if (url.hostname.includes('fonts.googleapis.com') ||
      url.hostname.includes('fonts.gstatic.com')) {
    event.respondWith(cacheFirst(event.request, 'savart-fonts'));
    return;
  }

  // Let Drive API and GIS requests go through to network always
  if (url.hostname.includes('googleapis.com') ||
      url.hostname.includes('accounts.google.com')) {
    return; // Don't intercept — browser handles normally
  }

  // Cross-origin requests (Discogs CDN, Last.fm, AudD, lrclib, etc.) must NOT
  // be intercepted — their servers don't send CORS headers for SW fetch(),
  // which causes the browser to block the request and throw a network error.
  // The browser handles these directly without the service worker.
  if (url.origin !== self.location.origin) {
    return;
  }

  // v3.5.744: fondos del tema Aura — caché propia que sobrevive a los cambios de versión
  if (url.pathname.includes('/backgrounds/')) {
    event.respondWith(cacheFirst(event.request, 'savart-bgs'));
    return;
  }

  // App shell (same-origin only): Cache First.
  // ignoreSearch=true: la página pide js/app.js?v=x.x.x pero el precache guarda
  // js/app.js sin query — sin esto el precache jamás matcheaba y el primer uso
  // offline tras instalar fallaba. Es seguro: el cache del shell se recrea vacío
  // en cada bump de versión (CACHE_NAME cambia), nunca conviven dos versiones.
  event.respondWith(cacheFirst(event.request, CACHE_NAME, /* ignoreSearch */ true));
});

/* ── Cache strategies ────────────────────────────────────── */

async function cacheFirst(request, cacheName, ignoreSearch = false) {
  const cache    = await caches.open(cacheName);
  const cached   = await cache.match(request, ignoreSearch ? { ignoreSearch: true } : undefined);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    // Offline and not cached — return a minimal offline page if it's navigation
    if (request.mode === 'navigate') {
      const offlinePage = await cache.match(`${BASE}/index.html`);
      if (offlinePage) return offlinePage;
    }
    throw err;
  }
}

/* ── Message handling ────────────────────────────────────── */

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data?.type === 'GET_VERSION') {
    event.ports[0]?.postMessage({ version: APP_VERSION });
  }
});
