/** Regresjoner: passordbytte, omstart av aktiv tofaktor og ugyldige kalenderomdirigeringer. */
require('dotenv').config();
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { pool } = require('../src/db');
const users = require('../src/repos/users');
const tenants = require('../src/repos/tenants');
const masters = require('../src/repos/masterAdmins');
const tofaktor = require('../src/tofaktor');
const { kodeFor } = require('../src/totp');
const { lagOkt, startServer, csrfFra } = require('./testhjelp');

async function sjekkOmdirigering() {
    const kilde = http.createServer((req, res) => {
        res.writeHead(302, { Location: 'http://[' });
        res.end();
    });
    await new Promise((resolve) => kilde.listen(0, '127.0.0.1', resolve));
    try {
        // Egen prosess: en feil i HTTP-callbacken må bli en avvist Promise, ikke prosesskrasj.
        const adresse = 'http://127.0.0.1:' + kilde.address().port;
        const kode = `require('./src/tryggHenting').hentTrygt(${JSON.stringify(adresse)}, { tillatPrivat: true })
            .then(() => process.exit(2), e => process.exit(e.kode === 'omdirigering' ? 0 : 3));`;
        const barn = spawn(process.execPath, ['-e', kode], { cwd: path.join(__dirname, '..'), stdio: 'pipe' });
        const utfall = await new Promise((resolve, reject) => {
            barn.on('error', reject);
            barn.on('exit', resolve);
        });
        assert.equal(utfall, 0, 'ugyldig Location skal avvises uten å krasje');
    } finally {
        await new Promise((resolve) => kilde.close(resolve));
    }
}

async function main() {
    await sjekkOmdirigering();
    const slug = 'zz-secfix-' + crypto.randomBytes(5).toString('hex');
    const epost = 'bruker@' + slug + '.local';
    const passord = 'Testpassord123!';
    let tenantId, brukerId, kontoId, masterId, server;
    try {
        tenantId = await tenants.opprett({ slug, navn: 'Sikkerhetstest', kalenderDomene: 'test.local', opprettetAv: null });
        const bruker = await users.opprettInvitasjon(tenantId, { navn: 'Test', epost, rolle: 'admin' });
        brukerId = bruker.id;
        await users.settPassordOgAktiver(brukerId, bcrypt.hashSync(passord, 4), { bekreftet: true });
        kontoId = (await users.finn(tenantId, brukerId)).konto_id;
        const [master] = await pool.query('INSERT INTO master_admins (epost, passord_hash, navn) VALUES (?, ?, ?)',
            ['master@' + slug + '.local', bcrypt.hashSync(passord, 4), 'Test']);
        masterId = master.insertId;
        server = await startServer();
        const base = '/t/' + slug;
        const gammel = lagOkt(server.basis);
        const kontoOkt = lagOkt(server.basis);
        await gammel.post(base + '/logg-inn', { epost, passord });
        await kontoOkt.post('/logg-inn', { epost, passord });
        assert.equal((await gammel.hent(base + '/min-konto')).status, 200);
        assert.equal((await kontoOkt.hent('/logg-inn/velg')).status, 200);

        await users.settPassordOgAktiver(brukerId, bcrypt.hashSync('NyttPassord123!', 4), { bekreftet: true });
        assert.equal((await gammel.hent(base + '/min-konto')).status, 302, 'gammel tenant-økt avvises');
        assert.equal((await kontoOkt.hent('/logg-inn/velg')).sted, '/logg-inn', 'gammel konto-økt avvises');
        const ny = lagOkt(server.basis);
        await ny.post(base + '/logg-inn', { epost, passord: 'NyttPassord123!' });
        assert.equal((await ny.hent(base + '/min-konto')).status, 200);

        const hemmelighet = tofaktor.lagHemmelighet();
        await users.settTotpHemmelighet(tenantId, brukerId, tofaktor.krypterHemmelighet(hemmelighet));
        await users.aktiverTotp(tenantId, brukerId, '');
        const side = await ny.hent(base + '/min-konto');
        assert.equal((await ny.post(base + '/min-konto/tofaktor/start', { csrf: csrfFra(side.tekst) })).status, 302);
        const etter = await users.finn(tenantId, brukerId);
        assert.equal(tofaktor.harTofaktor(etter), true);
        assert.equal(tofaktor.hemmelighetFor(etter), hemmelighet);
        assert.equal(await users.settTotpHemmelighet(tenantId, brukerId, 'overskrevet'), false);

        const ventende = lagOkt(server.basis);
        await ventende.post(base + '/logg-inn', { epost, passord: 'NyttPassord123!' });
        await users.settPassordOgAktiver(brukerId, bcrypt.hashSync('EndaNyttPassord123!', 4), { bekreftet: true });
        await ventende.post(base + '/logg-inn/kode', { kode: kodeFor(hemmelighet, Math.floor(Date.now() / 30000)) });
        assert.equal((await ventende.hent(base + '/min-konto')).status, 302, 'ventende tofaktor overlever ikke passordbytte');

        const masterOkt = lagOkt(server.basis);
        await masterOkt.post('/master/logg-inn', { epost: 'master@' + slug + '.local', passord });
        await masters.settTotpHemmelighet(masterId, tofaktor.krypterHemmelighet(hemmelighet));
        await masters.aktiverTotp(masterId, '');
        const masterSide = await masterOkt.hent('/master/tofaktor');
        assert.equal((await masterOkt.post('/master/tofaktor/start', { csrf: csrfFra(masterSide.tekst) })).status, 302);
        assert.equal(tofaktor.harTofaktor(await masters.finnVedId(masterId)), true);
        assert.equal(await masters.settTotpHemmelighet(masterId, 'overskrevet'), false);
        await pool.query('UPDATE master_admins SET passord_hash = ? WHERE id = ?', [bcrypt.hashSync('NyttMasterPassord!', 4), masterId]);
        assert.equal((await masterOkt.hent('/master/tofaktor')).sted, '/master');

        // Gamle informasjonskapsler må aldri automatisk få dagens passordmerke.
        const req = { session: { user: { id: brukerId, tenantId }, konto: { id: kontoId }, masterAdmin: { id: masterId } } };
        await require('../src/oktSikkerhet').kontroller(req, {}, () => {});
        assert.equal(req.session.user, null);
        assert.equal(req.session.konto, null);
        assert.equal(req.session.masterAdmin, null);
        console.log('Sikkerhetsregresjonene bestod.');
    } finally {
        if (server) await server.stopp();
        if (tenantId) {
            await pool.query('DELETE FROM feillogg WHERE siste_tenant_id = ?', [tenantId]);
            await pool.query('DELETE FROM tenants WHERE id = ?', [tenantId]);
        }
        if (kontoId) await users.ryddKontoer({ bare: [kontoId] });
        if (masterId) await pool.query('DELETE FROM master_admins WHERE id = ?', [masterId]);
        await pool.end();
    }
}
main().catch((feil) => { console.error(feil); process.exitCode = 1; pool.end(); });
