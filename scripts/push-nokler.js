/**
 * Lager VAPID-nøkkelparet Web Push trenger. Kjøres ÉN gang per installasjon.
 *
 * Byttes nøklene ut senere, slutter alle registrerte enheter å motta varsler
 * og hver bruker må skru på varsler på nytt. Ta vare på dem sammen med
 * databasepassordet.
 */
const webpush = require('web-push');
const n = webpush.generateVAPIDKeys();
console.log('Legg disse i .env:\n');
console.log(`VAPID_OFFENTLIG_NOKKEL=${n.publicKey}`);
console.log(`VAPID_PRIVAT_NOKKEL=${n.privateKey}`);
console.log('VAPID_KONTAKT=mailto:din@epost.no');
console.log('\nStart appen på nytt etterpå.');
