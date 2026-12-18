const assert = require('node:assert/strict');
const { legalPage, LEGAL_LANGUAGES, ACCOUNT_DELETION_HTML } = require('./legal');
const paths = {
  en: /Account &gt; Settings &gt; Delete Account/,
  es: /Cuenta > Configuración > Eliminar cuenta/,
  fr: /Compte > Paramètres > Supprimer le compte/,
  it: /Account > Impostazioni > Elimina account/,
  de: /Konto > Einstellungen > Konto löschen/,
};
for (const lang of LEGAL_LANGUAGES) {
  const privacy = legalPage('privacy', lang);
  const terms = legalPage('terms', lang);
  assert.match(privacy, /Google Cloud Run/);
  assert.match(privacy, /Render/);
  assert.match(privacy, paths[lang]);
  assert.doesNotMatch(terms, /Google Cloud Run/);
}
assert.match(ACCOUNT_DELETION_HTML, /Open Account, then Settings/);
console.log('Privacy hosting disclosures and in-app deletion navigation verified in five languages.');
