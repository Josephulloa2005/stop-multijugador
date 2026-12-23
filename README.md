# STOP! Multijugador

Juego de STOP para partidas en tiempo real entre dispositivos. La interfaz está diseñada primero para jugar en horizontal y mantiene el marcador, las categorías y las respuestas sincronizados en una sala.

## Configurar Supabase

1. En Supabase, habilita **Anonymous Sign-Ins** en la configuración de autenticación.
2. Abre **SQL Editor**, ejecuta el contenido de [`supabase/schema.sql`](supabase/schema.sql) y confirma que finaliza sin errores. El esquema crea las tablas, políticas RLS, funciones de sala y suscripciones Realtime.
3. En **Project Settings → API**, copia la URL del proyecto y su clave pública (publishable/anon). No uses ni publiques la `service_role` key.
4. Para ejecutar localmente, copia [`supabase-config.example.js`](supabase-config.example.js) como `supabase-config.js` y completa sus dos valores. Ese archivo está excluido de Git.
5. Sirve la carpeta desde un servidor local, por ejemplo con `python -m http.server 8000`, y abre `http://localhost:8000`.

La clave pública está pensada para estar en el navegador; el acceso se restringe mediante autenticación anónima y políticas RLS. No desactives RLS ni compartas claves secretas.

## GitHub Pages

La rama pública actual contiene la aplicación, pero todavía no incluye el workflow de GitHub Pages. GitHub requiere autorizar el permiso OAuth `workflow` para publicar ese archivo; por ahora no hay un sitio desplegado.

Cuando el workflow esté publicado:

1. Agrega las variables de Actions `SUPABASE_URL` y `SUPABASE_ANON_KEY` en **Settings → Secrets and variables → Actions → Variables**.
2. En **Settings → Pages**, selecciona **GitHub Actions** como fuente de publicación.
3. Publica cambios en la rama `main` o ejecuta manualmente **Publish STOP to GitHub Pages**. El workflow genera `supabase-config.js` durante el despliegue; las variables no se guardan en el repositorio.

Sin esas variables, crear y unirse a salas no estará disponible.

## Jugar en iPhone

Cuando Pages esté desplegado, abre su enlace en Safari y, si quieres una experiencia de app, usa **Compartir → Añadir a pantalla de inicio**. El manifiesto solicita orientación horizontal; iOS puede ignorar esa solicitud en Safari, por lo que la app muestra una indicación para girar el dispositivo y permite continuar en vertical.
