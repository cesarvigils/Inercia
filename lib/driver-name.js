/*
 * lib/driver-name.js
 *
 * How an account name is matched to a name in the lap-time sheet (MI TIEMPO
 * on /standings and RÉCORDS in the profile): ignoring case, accents, repeated
 * spaces and the tags the sheet adds at the end, "(S)" or "(T)".
 * "César Vigil (S)" matches "Cesar Vigil".
 */
export function normalizeDriverName(value) {
    return String(value || '')
        .replace(/(\s*\([a-z]\))+\s*$/i, '')
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase();
}
