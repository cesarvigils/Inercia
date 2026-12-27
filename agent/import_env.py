"""Copy only Firebase fields from the existing bot into an agent-only .env."""
from pathlib import Path
import sys
from dotenv import dotenv_values
from lan import firebase_certificate

FIELDS = ('FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY')


def import_settings(source, directory):
    source = Path(source).resolve()
    target = directory / '.env'
    if source == target.resolve() or target.exists():
        raise ValueError('Ya existe .env. Usá una carpeta nueva para el agente.')
    values = dotenv_values(source, encoding='utf-8-sig', interpolate=False)
    selected = {key: values[key] for key in FIELDS}
    firebase_certificate(selected)
    template = (directory / '.env.example').read_text(encoding='utf-8')
    config = [line for line in template.splitlines() if not line.startswith('GOOGLE_APPLICATION_CREDENTIALS=')]
    for key, value in selected.items():
        if not value or "'" in value or '$' in value:
            raise ValueError('Revisá las variables de Firebase.')
        config.append(f"{key}='{value}'")
    with target.open('x', encoding='utf-8') as f:
        target.chmod(0o600)
        f.write('\n'.join(config)+'\n')


if __name__ == '__main__':
    try:
        import_settings(sys.argv[1], Path(__file__).resolve().parent)
    except Exception:
        sys.exit('No se pudo importar. Revisá el archivo de origen y que no exista .env en la carpeta del agente.')
    print('Configuración de Firebase importada. La clave se guarda en .env. No compartas esa carpeta.')
