# Bitácora de Opciones — Starter v7.6.7 (desde base v7.5)

Paquete listo para crear el repo desde cero y publicar con **GitHub Pages**.
Incluye el **addon v7.6.7** (agrupar/compactar/borrar/restaurar).

## Publicación (GitHub Pages con Actions)
1. Crea un repo nuevo en GitHub (ej. `bitacora-opciones`).
2. Sube **todo** el contenido de esta carpeta a la **raíz** del repo.
3. En el repo: **Settings → Pages → Source: GitHub Actions**.
4. Ve a **Actions** y espera el job **Deploy to GitHub Pages**.
5. Abre tu URL (ej. `https://TU-USUARIO.github.io/TU-REPO/`).

## Servir en local
- Windows: `start_local_server.bat`
- macOS/Linux: `chmod +x start_local_server.sh && ./start_local_server.sh`

## Notas
- Los datos se guardan localmente (localStorage). Usa **Restaurar JSON** para migrar.
- Este starter usa la base v7.5; si necesitas el export **XLSX** nativo de v7.6.x, dímelo y te paso un módulo complementario.