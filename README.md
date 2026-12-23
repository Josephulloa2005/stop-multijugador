# STOP! Multijugador

Juego de STOP para jugar sin conexión en solitario o en tiempo real con amigos. La interfaz está diseñada primero para jugar en horizontal y guarda las partidas individuales en el dispositivo.

## Configurar Supabase

1. En Supabase, habilita **Anonymous Sign-Ins** en la configuración de autenticación.
2. Abre **SQL Editor**, ejecuta el contenido de [`supabase/schema.sql`](supabase/schema.sql) y confirma que finaliza sin errores. El esquema crea las tablas, políticas RLS, funciones de sala y suscripciones Realtime.
3. En **Project Settings → API**, copia la URL del proyecto y su clave pública (publishable/anon). No uses ni publiques la `service_role` key.
4. Para ejecutar localmente, copia [`supabase-config.example.js`](supabase-config.example.js) como `supabase-config.js` y completa sus dos valores. Ese archivo está excluido de Git.
5. Sirve la carpeta desde un servidor local, por ejemplo con `python -m http.server 8000`, y abre `http://localhost:8000`.

La clave pública está pensada para estar en el navegador; el acceso se restringe mediante autenticación anónima y políticas RLS. No desactives RLS ni compartas claves secretas.

## GitHub Pages

La app está publicada en https://josephulloa2005.github.io/stop-multijugador/. El workflow de GitHub Actions la actualiza al publicar cambios en `main`.

Para habilitar el multijugador, agrega las variables `SUPABASE_URL` y `SUPABASE_ANON_KEY` en **Settings → Secrets and variables → Actions → Variables**. El workflow genera `supabase-config.js` durante el despliegue; los valores no se guardan en el repositorio. Sin esas variables, el sitio carga, pero crear y unirse a salas no estará disponible.

## Jugar en iPhone

Abre el enlace de Pages mientras tengas internet al menos una vez para que la app pueda guardar sus archivos sin conexión. Luego elige **Jugar sin conexión** para iniciar una partida individual; tus respuestas, rondas y puntaje quedan guardados en ese navegador. Para abrir la app sin conexión en iPhone, usa **Compartir → Añadir a pantalla de inicio**. El manifiesto solicita orientación horizontal; iOS puede ignorar esa solicitud en Safari, por lo que la app muestra una indicación para girar el dispositivo y permite continuar en vertical.
