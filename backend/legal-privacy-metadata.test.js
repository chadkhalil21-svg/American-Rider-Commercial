const assert = require('node:assert/strict');
const { legalPage, LEGAL_LANGUAGES, ACCOUNT_DELETION_HTML } = require('./legal');
const paths = {
  en: /Account &gt; Account Preferences &gt; Delete Account/,
  es: /Cuenta > Preferencias de la Cuenta > Eliminar cuenta/,
  fr: /Compte > Préférences du Compte > Supprimer le compte/,
  it: /Account > Preferenze dell’Account > Elimina account/,
  de: /Konto > Kontoeinstellungen > Konto löschen/,
};
assert.deepEqual([...LEGAL_LANGUAGES].sort(), Object.keys(paths).sort());
for (const lang of LEGAL_LANGUAGES) {
  const privacy = legalPage('privacy', lang);
  const terms = legalPage('terms', lang);
  assert.match(privacy, /Google Cloud Run/);
  assert.match(privacy, /Render/);
  assert.match(privacy, paths[lang]);
  assert.doesNotMatch(terms, /Google Cloud Run/);
}
assert.match(ACCOUNT_DELETION_HTML, /Open Account, then Account Preferences/);
console.log('Privacy hosting disclosures and in-app deletion navigation verified in five languages.');
