#!/usr/bin/env node
/**
 * Regresjonstest for flyttingen til showflow.church (src/flytting.js, v1.59):
 * de gamle adressene sendes videre med samme sti, kalenderfeeden svarer der den
 * er (med lenker til den nye adressen), og ingenting annet berøres. Mot en liten
 * Express-app på en lokal port med samme mellomvare og «trust proxy» som
 * server.js. Ingen database.
 */
process.env.BASE_URL = 'https://showflow.church';
process.env.GAMLE_DOMENER = 'teknikker.wlg.no, WWW.showflow.church';

const http = require('http');
const express = require('express');
const { config } = require('../src/config');
const flytting = require('../src/flytting');
const { grunnUrlFraForesporsel } = require('../src/helpers');

let feil = 0;
let kjort = 0;

function sjekk(beskrivelse, faktisk, forventet) {
    kjort++;
    const a = JSON.stringify(faktisk);
    const b = JSON.stringify(forventet);
    if (a !== b) {
        feil++;
        console.error(`  FEIL: ${beskrivelse}\n        fikk      ${a}\n        forventet ${b}`);
    }
}

const app = express();
app.set('trust proxy', 'loopback');
app.use(flytting.mellomvare);
// Svarer med adressen appen ville brukt i lenkene sine.
app.use((req, res) => res.type('text/plain').send(grunnUrlFraForesporsel(req)));

function hent(server, metode, vert, sti) {
    return new Promise((ok, avvis) => {
        const req = http.request(
            { host: '127.0.0.1', port: server.address().port, method: metode, path: sti, headers: { Host: vert } },
            (res) => {
                let body = '';
                res.on('data', (d) => (body += d));
                res.on('end', () => ok({ status: res.statusCode, til: res.headers.location || null, body }));
            }
        );
        req.on('error', avvis);
        req.end();
    });
}

(async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((ok) => server.once('listening', ok));
    const kall = (metode, vert, sti) => hent(server, metode, vert, sti);

    console.log('Gamle adresser sendes videre:');
    let r = await kall('GET', 'teknikker.wlg.no', '/');
    sjekk('forsiden', [r.status, r.til], [301, 'https://showflow.church/']);
    r = await kall('GET', 'teknikker.wlg.no', '/t/test/mote/5?fane=plan');
    sjekk('sti og spørring beholdes', [r.status, r.til], [301, 'https://showflow.church/t/test/mote/5?fane=plan']);
    r = await kall('HEAD', 'teknikker.wlg.no', '/master');
    sjekk('HEAD', [r.status, r.til], [301, 'https://showflow.church/master']);
    r = await kall('POST', 'teknikker.wlg.no', '/t/test/logg-inn');
    sjekk('skjema: 308, så metoden beholdes', [r.status, r.til], [308, 'https://showflow.church/t/test/logg-inn']);
    r = await kall('GET', 'TEKNIKKER.WLG.NO', '/no');
    sjekk('store bokstaver i vertsnavnet', [r.status, r.til], [301, 'https://showflow.church/no']);
    r = await kall('GET', 'teknikker.wlg.no:443', '/style.css');
    sjekk('vert med port, statiske filer', [r.status, r.til], [301, 'https://showflow.church/style.css']);
    r = await kall('GET', 'www.showflow.church', '/demo');
    sjekk('www til hoveddomenet', [r.status, r.til], [301, 'https://showflow.church/demo']);
    r = await kall('GET', 'teknikker.wlg.no', '//ond.example/x');
    sjekk('dobbel skråstrek blir ikke en annen vert', r.til.startsWith('https://showflow.church/'), true);

    console.log('Kalenderfeeden og helsesjekken svarer der de er:');
    r = await kall('GET', 'teknikker.wlg.no', '/t/test/feed.ics?k=abc&person=3');
    sjekk('feeden svarer (200)', r.status, 200);
    sjekk('lenkene i feeden peker til den nye adressen', r.body, 'https://showflow.church');
    r = await kall('GET', 'teknikker.wlg.no', '/t/test/feed.ics/');
    sjekk('feeden med skråstrek til slutt', r.status, 200);
    r = await kall('GET', 'teknikker.wlg.no', '/t/test/feed.icsx');
    sjekk('bare selve feeden er unntatt', r.status, 301);
    r = await kall('GET', 'teknikker.wlg.no', '/healthz');
    sjekk('helsesjekken', r.status, 200);

    console.log('Andre adresser berøres ikke:');
    r = await kall('GET', 'showflow.church', '/');
    sjekk('den nye adressen', [r.status, r.body], [200, 'https://showflow.church']);
    r = await kall('GET', 'moteplan.betesdaeiken.no', '/');
    sjekk('en menighets egendomene', [r.status, r.body], [200, 'https://moteplan.betesdaeiken.no']);
    r = await kall('GET', 'localhost:3000', '/');
    sjekk('utvikling på localhost', [r.status, r.body], [200, 'http://localhost:3000']);

    console.log('Feiloppsett:');
    config.gamleDomener.push('showflow.church');
    r = await kall('GET', 'showflow.church', '/');
    sjekk('den nye adressen i GAMLE_DOMENER ved en feil: ingen løkke', r.status, 200);
    config.gamleDomener.pop();
    const lagret = config.baseUrlOverride;
    config.baseUrlOverride = '';
    r = await kall('GET', 'teknikker.wlg.no', '/');
    sjekk('uten BASE_URL sendes ingenting videre', [r.status, r.body], [200, 'https://teknikker.wlg.no']);
    config.baseUrlOverride = 'ikke en adresse';
    r = await kall('GET', 'teknikker.wlg.no', '/');
    sjekk('med ugyldig BASE_URL sendes ingenting videre', r.status, 200);
    const { oppstartsAdvarsler } = require('../src/config');
    sjekk('og oppstarten sier fra', oppstartsAdvarsler().some((a) => a.startsWith('GAMLE_DOMENER er satt')), true);
    config.baseUrlOverride = lagret;
    sjekk('ingen advarsel med gyldig BASE_URL', oppstartsAdvarsler().some((a) => a.startsWith('GAMLE_DOMENER')), false);

    server.close();
    console.log(`\n${kjort - feil} av ${kjort} sjekker OK`);
    process.exit(feil ? 1 : 0);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
