/* demo stand-in for firebase/storage: the proof is not sent anywhere. */
export const getStorage = () => ({});
export const ref = (_storage, path) => ({ fullPath: path });
export const uploadBytes = async (target) => ({ ref: target });
