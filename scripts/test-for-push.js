#!/usr/bin/env node
/**
 * Testene før en push til produksjonen (v1.61). Kjøres av git-kroken
 * scripts/git-hooks/pre-push, som slås på med `npm run installer-git-kroker`.
 *
 * En push til `nodedash main` ER en utrulling — Nodedash bygger og starter appen med en
 * gang — og det fantes ingen automatisk test mellom «commit» og «i drift». Kroken stopper
 * pushen når `npm test` feiler.
 *
 * Testene kjøres på NØYAKTIG commiten som skal ut, i en midlertidig arbeidskopi
 * (git worktree), ikke i mappa du står i: der kan det ligge endringer som ikke er
 * commitet (dine eller fra en annen økt), og da ville testene sagt «grønt» om noe annet
 * enn det som rulles ut. Nettopp det skjedde med 1.59.0.
 *
 * node_modules lånes fra mappa (en lenke) når package-lock.json er lik; ellers kjøres
 * `npm ci` i kopien. .env kopieres inn, siden testene trenger databasen.
 *
 * Nødutgang: `git push --no-verify` hopper over kroken. Bare når du vet hvorfor.
 *
 *   node scripts/test-for-push.js <commit> [<commit> …]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROT = path.join(__dirname, '..');
const OPPSUMMERING = /^(Alle \d+ sjekker gikk gjennom\.|\d+ av \d+ sjekker OK)$/;

function git(args) {
    const r = spawnSync('git', args, { cwd: ROT, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
    return r.stdout.trim();
}

/** Mappa med Node 20 — testene krever det (se CLAUDE.md), og shellen her har Node 17. */
function nodeMappe() {
    if (Number(process.versions.node.split('.')[0]) >= 20) return path.dirname(process.execPath);
    for (const m of ['/opt/homebrew/opt/node@20/bin', '/usr/local/opt/node@20/bin']) {
        if (fs.existsSync(path.join(m, 'node'))) return m;
    }
    return null;
}

const les = (fil) => (fs.existsSync(fil) ? fs.readFileSync(fil, 'utf8') : null);

function kjor(kommando, args, { cwd, env, logg }) {
    return new Promise((ferdig) => {
        const ut = fs.openSync(logg, 'a');
        const barn = spawn(kommando, args, { cwd, env, stdio: ['ignore', ut, ut] });
        barn.on('error', (feil) => {
            fs.appendFileSync(logg, `\n${feil.message}\n`);
            fs.closeSync(ut);
            ferdig(1);
        });
        barn.on('close', (kode) => {
            fs.closeSync(ut);
            ferdig(kode === null ? 1 : kode);
        });
    });
}

async function testCommit(sha, env) {
    const tittel = git(['log', '-1', '--format=%s', sha]);
    console.log(`\nTester ${sha.slice(0, 7)} «${tittel}» før push …`);
    const mappe = fs.mkdtempSync(path.join(os.tmpdir(), 'showflow-push-'));
    const kopi = path.join(mappe, 'kopi');
    const logg = path.join(mappe, 'test.log');
    const lenke = path.join(kopi, 'node_modules');
    git(['worktree', 'add', '--detach', '--quiet', kopi, sha]);
    let bestatt = false;
    try {
        if (fs.existsSync(path.join(ROT, '.env'))) fs.copyFileSync(path.join(ROT, '.env'), path.join(kopi, '.env'));
        const sammeLaas = fs.existsSync(path.join(ROT, 'node_modules'))
            && les(path.join(ROT, 'package-lock.json')) === les(path.join(kopi, 'package-lock.json'));
        if (sammeLaas) {
            fs.symlinkSync(path.join(ROT, 'node_modules'), lenke, 'dir');
        } else {
            console.log('  package-lock.json er endret — kjører npm ci i kopien …');
            if (await kjor('npm', ['ci', '--no-audit', '--no-fund'], { cwd: kopi, env, logg }) !== 0) {
                console.error(`\n  npm ci feilet — pushen er stoppet. Loggen: ${logg}\n`);
                return false;
            }
        }
        const t0 = Date.now();
        const kode = await kjor('npm', ['test'], { cwd: kopi, env, logg });
        const linjer = fs.readFileSync(logg, 'utf8').split('\n');
        for (const l of linjer) if (OPPSUMMERING.test(l.trim())) console.log('  ' + l.trim());
        const sek = Math.round((Date.now() - t0) / 1000);
        if (kode === 0) {
            console.log(`  Grønt på ${sek} s — pushen fortsetter.\n`);
            bestatt = true;
        } else {
            console.error('\n' + linjer.slice(-60).join('\n'));
            console.error(`\n  Testene feilet etter ${sek} s — pushen er stoppet. Hele loggen: ${logg}\n`);
        }
        return bestatt;
    } finally {
        // Lenken fjernes først, så ingenting under kan nå den ekte node_modules.
        try {
            if (fs.lstatSync(lenke).isSymbolicLink()) fs.unlinkSync(lenke);
        } catch { /* finnes ikke */ }
        try {
            git(['worktree', 'remove', '--force', kopi]);
        } catch (feil) {
            console.error(`  Fikk ikke fjernet arbeidskopien ${kopi}: ${feil.message}`);
        }
        // Loggen beholdes når noe feilet; ellers ryddes testens egen mappe.
        if (bestatt) fs.rmSync(mappe, { recursive: true, force: true });
    }
}

async function main() {
    const shas = [...new Set(process.argv.slice(2))];
    if (!shas.length) {
        console.log('Bruk: node scripts/test-for-push.js <commit> [<commit> …]');
        process.exit(2);
    }
    const mappe = nodeMappe();
    if (!mappe) {
        console.error('\nFant ikke Node 20 (testene krever det) — pushen er stoppet. Installer node@20, eller push med --no-verify.\n');
        process.exit(1);
    }
    // Ingen GIT_*-variabler fra kroken inn i testene: de ville pekt git-kommandoer i
    // kopien tilbake på hovedmappa.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
    env.PATH = mappe + path.delimiter + (process.env.PATH || '');
    git(['worktree', 'prune']); // rester etter en avbrutt kjøring (bare de som ikke finnes lenger)
    for (const sha of shas) {
        if (!(await testCommit(sha, env))) process.exit(1);
    }
    process.exit(0);
}

main().catch((feil) => {
    console.error(`\nTestene før push kunne ikke kjøres: ${feil.message}\nPushen er stoppet.\n`);
    process.exit(1);
});
