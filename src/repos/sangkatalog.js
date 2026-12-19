const { pool } = require('../db');

/**
 * Den felles katalogen over sanger fra sangbibliotek som lovsang.no (v1.105, migrering 095). Ikke per organisasjon:
 * bakgrunnsjobben (src/sangkilder/katalog.js) fyller den én gang for alle, og importen (src/sangkilder/importer.js)
 * leser den. Se src/sangkilder/index.js for kildene.
 */

const tilListe = (tema) => {
    try {
        const verdi = JSON.parse(tema || '[]');
        return Array.isArray(verdi) ? verdi.map(String) : [];
    } catch {
        return [];
    }
};

/** Radene til én kilde, til bakgrunnsjobben: hva som finnes, når det ble endret hos kilden, og om det er gammelt. */
async function hentForJobben(kilde) {
    const [rader] = await pool.query(
        `SELECT kilde_id, endret_hos_kilde, borte, hentet < NOW() - INTERVAL 30 DAY AS gammel
           FROM sangkatalog WHERE kilde = ?`, [kilde]);
    return rader;
}

/** Lagrer en sang som er hentet (ny, endret eller tilbake etter å ha vært borte). */
async function lagre(kilde, { kildeId, lenke, endret }, s) {
    await pool.query(
        `INSERT INTO sangkatalog (kilde, kilde_id, lenke, tittel, artist, toneart, tempo_bpm, taktart, ccli_nummer, album, aar,
                                  opphavsrett, laatskriver, tema, chordpro, endret_hos_kilde, hentet, borte, feil)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), FALSE, NULL)
         ON DUPLICATE KEY UPDATE lenke = VALUES(lenke), tittel = VALUES(tittel), artist = VALUES(artist), toneart = VALUES(toneart),
             tempo_bpm = VALUES(tempo_bpm), taktart = VALUES(taktart), ccli_nummer = VALUES(ccli_nummer), album = VALUES(album),
             aar = VALUES(aar), opphavsrett = VALUES(opphavsrett), laatskriver = VALUES(laatskriver), tema = VALUES(tema),
             chordpro = VALUES(chordpro), endret_hos_kilde = VALUES(endret_hos_kilde), hentet = NOW(), borte = FALSE, feil = NULL`,
        [kilde, kildeId, lenke, s.tittel, s.artist || null, s.toneart || null, s.tempoBpm || null, s.taktart || null, s.ccliNummer || null,
            s.album || null, s.aar || null, s.opphavsrett || null, s.laatskriver || null, JSON.stringify(s.tema || []), s.chordpro || null,
            endret || null]
    );
}

/** En sang som ikke kunne hentes på nytt: den gamle dataen står, og feilen huskes. */
async function merkFeil(kilde, kildeId, feil) {
    await pool.query('UPDATE sangkatalog SET feil = ? WHERE kilde = ? AND kilde_id = ?', [String(feil).slice(0, 500), kilde, kildeId]);
}

/** Merker sangene som ikke står i `finnes` som borte. Gir antallet som ble borte nå. */
async function merkBorte(kilde, finnes) {
    if (!finnes.length) return 0;
    const [res] = await pool.query(
        'UPDATE sangkatalog SET borte = TRUE WHERE kilde = ? AND borte = FALSE AND kilde_id NOT IN (?)', [kilde, finnes]);
    return res.affectedRows;
}

/** { sistSjekket, sistFeil, nylig (sjekket de siste `timer` timene), antall } for en kilde. */
async function status(kilde, timer = 20) {
    const [[rad]] = await pool.query(
        `SELECT k.sist_sjekket, k.sist_feil, k.sist_sjekket > NOW() - INTERVAL ? HOUR AS nylig,
                (SELECT COUNT(*) FROM sangkatalog s WHERE s.kilde = ? AND s.borte = FALSE) AS antall
           FROM (SELECT ? AS kilde) x LEFT JOIN sangkilder k ON k.kilde = x.kilde`, [timer, kilde, kilde]);
    return { sistSjekket: rad.sist_sjekket || null, sistFeil: rad.sist_feil || null, nylig: Boolean(rad.nylig), antall: Number(rad.antall) || 0 };
}

/** Når kilden ble sjekket (null: ikke endre) og siste feil (null: ingen). */
async function settStatus(kilde, { sjekket, feil }) {
    await pool.query(
        `INSERT INTO sangkilder (kilde, sist_sjekket, sist_feil) VALUES (?, IF(?, NOW(), NULL), ?)
         ON DUPLICATE KEY UPDATE sist_sjekket = IF(?, NOW(), sist_sjekket), sist_feil = VALUES(sist_feil)`,
        [kilde, sjekket ? 1 : 0, feil ? String(feil).slice(0, 500) : null, sjekket ? 1 : 0]);
}

function somSang(r) {
    return {
        id: r.id, kilde: r.kilde, kildeId: r.kilde_id, lenke: r.lenke, tittel: r.tittel, artist: r.artist || '',
        toneart: r.toneart || '', tempoBpm: r.tempo_bpm || null, taktart: r.taktart || '', ccliNummer: r.ccli_nummer || '',
        album: r.album || '', aar: r.aar || '', opphavsrett: r.opphavsrett || '', laatskriver: r.laatskriver || '',
        tema: tilListe(r.tema), chordpro: r.chordpro === undefined ? undefined : r.chordpro || '',
        harChordpro: r.chordpro === undefined ? Boolean(r.har_chordpro) : Boolean(r.chordpro),
    };
}

/** Sangene til en kilde som ikke er borte, uten akkordarkene (lista på importsiden). */
async function hentListe(kilde) {
    const [rader] = await pool.query(
        `SELECT id, kilde, kilde_id, lenke, tittel, artist, toneart, tempo_bpm, taktart, ccli_nummer, album, aar, opphavsrett, laatskriver, tema,
                (chordpro IS NOT NULL AND chordpro <> '') AS har_chordpro
           FROM sangkatalog WHERE kilde = ? AND borte = FALSE`, [kilde]);
    return rader.map(somSang).sort((a, b) => a.tittel.localeCompare(b.tittel, 'nb') || a.artist.localeCompare(b.artist, 'nb'));
}

/** Hele sangene (med akkordarkene) for id-ene, bare fra denne kilden og ikke borte. */
async function hentForIder(kilde, ider) {
    const tall = [...new Set((ider || []).map((i) => parseInt(i, 10)).filter((i) => Number.isInteger(i) && i > 0))];
    if (!tall.length) return [];
    const [rader] = await pool.query('SELECT * FROM sangkatalog WHERE kilde = ? AND borte = FALSE AND id IN (?)', [kilde, tall]);
    return rader.map(somSang).sort((a, b) => a.tittel.localeCompare(b.tittel, 'nb'));
}

/** Hele katalogen fra en kilde med akkordarkene, uten sangene som er borte («Fyll ut sangene vi har»). */
async function hentAlle(kilde) {
    const [rader] = await pool.query('SELECT * FROM sangkatalog WHERE kilde = ? AND borte = FALSE ORDER BY id', [kilde]);
    return rader.map(somSang);
}

module.exports = { hentForJobben, lagre, merkFeil, merkBorte, status, settStatus, hentListe, hentForIder, hentAlle };
