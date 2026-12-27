/* Demo: en lugar de firebase/storage. Cualquier comprobante es este dibujo. */
const RECEIPT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 420" font-family="sans-serif"><rect width="320" height="420" fill="#fff"/><text x="160" y="60" text-anchor="middle" font-size="22" font-weight="700">BANCO DE PRUEBA</text><text x="160" y="92" text-anchor="middle" font-size="14">Transferencia enviada</text><path d="M30 120H290M30 330H290" stroke="#bbb"/><text x="30" y="160" font-size="15">Para: Simuladores Inercia</text><text x="30" y="195" font-size="15">Cuenta: 000-000-000</text><text x="30" y="230" font-size="15">Referencia: 123456</text><text x="160" y="375" text-anchor="middle" font-size="15">Comprobante inventado</text></svg>`;
export const getStorage = () => ({});
export const ref = (_storage, path) => ({ fullPath: path });
export const getDownloadURL = async () => `data:image/svg+xml,${encodeURIComponent(RECEIPT)}`;

// El panel simula la instalación localmente y nunca debe subir un archivo real.
export const uploadBytesResumable = () => { throw new Error('Storage desactivado en demo'); };
