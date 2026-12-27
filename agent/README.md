# Servidores LAN de Inercia • primera versión

El panel administra perfiles propios y procesos de acServer.exe en una PC Windows.
No importa perfiles de Content Manager ni controla sesiones abiertas por otro programa.
La integración usa conexiones salientes a Firebase. No se abre un puerto de administración.
La cuenta de Windows necesita permisos de escritura en la carpeta del servidor.
No ejecutes el agente como administrador.

## Antes de conectar el bot

1. Usá primero un proyecto Firebase de prueba, con las variables VITE_FIREBASE_* del panel apuntando a ese proyecto. Creá un usuario de Auth y su documento adminUsers/{uid} con enabled true y role admin. No mezcles datos reales con pruebas.
2. Integrá únicamente los dos bloques acLan de firestore.rules en las reglas vigentes. Para subir ZIP, integrá agent/storage.rules.fragment en las de Storage. Conservá las reglas existentes y comprobá que ningún otro bloque otorgue acceso general. Los empleados no deben poder leer ni escribir acLan.
3. Usá credenciales dedicadas al agente, guardadas fuera del repositorio y accesibles solo a su cuenta Windows. Necesita leer adminUsers, leer y eliminar acLan/request, escribir acLan/status y leer y borrar objetos ac-mods/ del bucket. El SDK Admin no aplica las reglas de clientes. Limitá los permisos IAM. Configurá el borrado automático de archivos abandonados bajo ac-mods/ después de un día.
4. Instalá Python 3.13 y Assetto Corsa Dedicated Server. Verificá que acServer.exe funcione, que cfg/server_cfg.ini contenga una configuración válida y que content tenga los vehículos y circuitos exportados desde Content Manager. Hacé una copia antes de probar. Cerrá sesiones externas que ocupen los mismos puertos.

## Importar desde el bot de WhatsApp

Extraé el ZIP en una carpeta privada nueva y separada del bot. Con Python 3.13 instalado, arrastrá el archivo .env original sobre Configurar.cmd. Se copian únicamente FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL y FIREBASE_PRIVATE_KEY. La cuenta conserva sus permisos actuales. Protegé el .env generado y no compartas la carpeta. Si usás esta opción, omití la configuración manual con JSON. Iniciar.cmd conecta el agente al proyecto de la cuenta y acepta órdenes de administradores. Antes de iniciarlo revisá el proyecto y las reglas. Agregá AC_STORAGE_BUCKET para cargas web o usá server/inbox.

## Alternativa manual con JSON en PowerShell desde esta carpeta

    py -3.13 -m venv .venv
    .\.venv\Scripts\python.exe -m pip install -r requirements.txt
    if (!(Test-Path .env)) { Copy-Item .env.example .env }
    notepad .env

Guardá la clave JSON en C:\Inercia\private\agent.json o ajustá GOOGLE_APPLICATION_CREDENTIALS a su ruta. No pegues la clave en .env. Para subir ZIP desde el panel completá AC_STORAGE_BUCKET sin gs://. El agente lee .env junto a lan.py al arrancar. Las variables de Windows tienen prioridad. Reiniciá el agente si cambiás el archivo.

    .\.venv\Scripts\python.exe lan.py

Si Steam instaló el servidor por separado, cambiá AC_SERVER_DIR a la carpeta que contiene acServer.exe. Mantené la consola abierta. Para una instalación permanente usá el Programador de tareas de Windows con las mismas variables y cuenta. No inicies dos agentes para el mismo proyecto.

## Primera prueba en el local

- Abrí #servidores con una cuenta administradora y esperá “Bot conectado”. La hora del navegador y de la PC debe estar sincronizada. El bot actualiza el estado cada 15 segundos. Si pasan 45 segundos sin señal se desactivan las órdenes. El último estado mostrado puede quedar desactualizado, especialmente durante instalaciones grandes.
- Creá una práctica para una plaza. Elegí un auto y circuito ya instalados en el bot y en un simulador. Conservá los demás parámetros del archivo base, incluida su contraseña. Verificá la invitación LAN desde ese simulador y recién después probá diez plazas. El estado indica que el proceso está vivo, no confirma que se pueda entrar.
- Permití únicamente los puertos elegidos en la red local privada (TCP/UDP del juego y HTTP TCP). No abras puertos del router. Cada servidor en ejecución necesita puertos diferentes. No se asignan PCs individuales. El límite total es 10 plazas, sin garantía de rendimiento para varias carreras simultáneas.
- Detener termina el proceso y desconecta pilotos. Eliminar borra el perfil de inercia-presets.json, conserva contenido, archivos generados y registros en cfg/inercia-ID/server.log. Tras una caída del agente verificá procesos externos en Windows antes de volver a iniciar.
- Mods de confianza únicamente. Un ZIP por auto o circuito con content/cars/ID/... o content/tracks/ID/... (content opcional). Máximo 512 MB por web, 4 GiB descomprimidos y 20 000 entradas. Alternativa local: server/inbox y Actualizar. No reemplaza carpetas existentes ni admite plugins, ejecutables o archivos que requieran scripts. Comprobá compatibilidad en un rig. No distribuye contenido a las PCs. Los setups INI de hasta 64 KiB se guardan en server/setups con el modelo como prefijo. El agente lee skins de content/cars/ID/skins o del juego en la carpeta superior.
- El comando se consume antes de ejecutarlo y no se reintenta automáticamente. Si falta confirmación, verificá la consola y el proceso antes de repetirlo. El catálogo y los perfiles deben caber en un documento Firestore (1 MiB). El monitoreo genera lecturas y escrituras.

## Pruebas sin el bot

Desde la raíz, npm test y python -B -m unittest discover -s agent.
Para el panel sin Firebase, usá npm run demo con dependencias instaladas para tu sistema. Ingresá como admin@inercia.test con demo1234 y abrí #servidores. Los cambios de la demo son locales y los archivos no se suben.
