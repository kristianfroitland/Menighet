/**
 * Innholdet i en demo (v1.58): en oppdiktet menighet med folk, roller, sanger og
 * møter, på norsk og engelsk. Brukes av src/demo.js.
 *
 * SANGENE ER FRITT TILGJENGELIGE — salmer fra 1700- og 1800-tallet (forfatterne døde
 * for over 70 år siden). Legg aldri inn tekst fra en sang som fortsatt er vernet: en
 * demo er offentlig for hvem som helst. Akkordene er skrevet for demoen.
 *
 * Personene er oppdiktet. E-postadressene slutter på .invalid (RFC 2606), som aldri
 * kan leveres — selv om noe en dag forsøkte å sende til dem.
 */

// Fire personer man kan prøve appen som, og hva de får se.
const PERSONAS = {
    admin: 'mari',
    moteleder: 'jonas',
    musiker: 'amalie',
    frivillig: 'sander',
};

// Navnene er de samme på begge språk. `tilgang` er appens auth-rolle; `vanlige` er
// bemanningsrollene personen pleier å ha (grunnlaget for «Foreslå bemanning»).
// Intercom (v1.85): de som er lagt til i de to lukkede kanalene (Lyd og Lys). Admin har alltid tilgang.
const INTERCOM_MEDLEMMER = [['sander', 'lars', 'jonas'], ['henrik', 'ola', 'jonas']];

const PERSONER = [
    { key: 'mari', navn: 'Mari Lund', tilgang: 'admin', vanlige: ['moteleder', 'vert'] },
    { key: 'jonas', navn: 'Jonas Berg', tilgang: 'moteleder', vanlige: ['moteleder'] },
    { key: 'amalie', navn: 'Amalie Holm', tilgang: 'member', vanlige: ['vokal', 'gitar'] },
    { key: 'sander', navn: 'Sander Vik', tilgang: 'member', vanlige: ['lyd'] },
    { key: 'kari', navn: 'Kari Berge', tilgang: 'ansatt', vanlige: ['vert'] },
    { key: 'lars', navn: 'Lars Moen', tilgang: 'member', vanlige: ['lyd'] },
    { key: 'henrik', navn: 'Henrik Dahl', tilgang: 'member', vanlige: ['lys'] },
    { key: 'ola', navn: 'Ola Nordby', tilgang: 'member', vanlige: ['propresenter'] },
    { key: 'ingrid', navn: 'Ingrid Solheim', tilgang: 'member', vanlige: ['vert'] },
    { key: 'nora', navn: 'Nora Bakke', tilgang: 'member', vanlige: ['vokal'] },
    { key: 'erik', navn: 'Erik Strand', tilgang: 'member', vanlige: ['gitar'] },
    { key: 'sofie', navn: 'Sofie Lie', tilgang: 'member', vanlige: ['keys'] },
    { key: 'thomas', navn: 'Thomas Haug', tilgang: 'member', vanlige: ['trommer'] },
    { key: 'martin', navn: 'Martin Ek', tilgang: 'member', vanlige: ['bass'] },
    { key: 'emma', navn: 'Emma Vik', tilgang: 'sondagsskoleleder', vanlige: ['sondagsskole'] },
    { key: 'per', navn: 'Per Aas', tilgang: 'member', vanlige: ['kjokken'] },
    { key: 'hanne', navn: 'Hanne Ruud', tilgang: 'member', vanlige: ['kjokken'] },
];

// Akkordark i ChordPro. Seksjonsnavnene står som {v} (vers) og {r} (refreng) og
// byttes til språkets ord, så EasyWorship-eksporten og Notestativet får riktige
// etiketter på begge språk.
const SANGER = [
    {
        key: 'amazing', tittel: 'Amazing Grace', artist: 'John Newton', toneart: 'G', tempo: 72, takt: '3/4',
        tekst: `{comment: {v} 1}
[G]Amazing [G7]grace, how [C]sweet the [G]sound
That saved a [Em]wretch like [D]me
I [G]once was [G7]lost, but [C]now am [G]found
Was [Em]blind, but [D]now I [G]see

{comment: {v} 2}
'Twas [G]grace that [G7]taught my [C]heart to [G]fear
And grace my [Em]fears re[D]lieved
How [G]precious [G7]did that [C]grace ap[G]pear
The [Em]hour I [D]first be[G]lieved`,
    },
    {
        key: 'holy', tittel: 'Holy, Holy, Holy', artist: 'Reginald Heber', toneart: 'D', tempo: 84, takt: '4/4',
        tekst: `{comment: {v} 1}
[D]Holy, holy, [Bm]holy! [G]Lord God Al[D]mighty!
Early in the [Bm]morning our [E]song shall rise to [A]Thee
[D]Holy, holy, [Bm]holy! [G]Merciful and [D]mighty!
[G]God in three [D]Persons, [G]bless[A]ed Trini[D]ty!`,
    },
    {
        key: 'vision', tittel: 'Be Thou My Vision', artist: 'Mary Byrne / Eleanor Hull', toneart: 'D', tempo: 76, takt: '3/4',
        tekst: `{comment: {v} 1}
[D]Be Thou my [G]Vision, O [D]Lord of my heart
[G]Naught be all [D]else to me, [Bm]save that Thou [A]art
[D]Thou my best [G]Thought, by [D]day or by [G]night
[D]Waking or [G]sleeping, Thy [D]presence my [A]light`,
    },
    {
        key: 'well', tittel: 'It Is Well with My Soul', artist: 'Horatio Spafford', toneart: 'C', tempo: 70, takt: '4/4',
        tekst: `{comment: {v} 1}
When [C]peace like a [F]river at[C]tendeth my way
When [Am]sorrows like [D7]sea billows [G]roll
What[C]ever my [F]lot, Thou hast [C]taught me to [Am]say
It is [C]well, it is [G7]well with my [C]soul

{comment: {r}}
It is [G]well (it is well) with my [C]soul (with my soul)
It is [F]well, it is [G7]well with my [C]soul`,
    },
    {
        key: 'assurance', tittel: 'Blessed Assurance', artist: 'Fanny Crosby', toneart: 'D', tempo: 96, takt: '3/4',
        tekst: `{comment: {v} 1}
[D]Blessed as[G]surance, [D]Jesus is mine
O what a [E]foretaste of [A]glory di[A7]vine
[D]Heir of sal[G]vation, [D]purchase of God
[G]Born of His [D]Spirit, [A]washed in His [D]blood

{comment: {r}}
[D]This is my story, this [G]is my [D]song
Praising my Savior [E]all the day [A]long
[D]This is my story, this [G]is my [D]song
[G]Praising my [D]Savior [A]all the day [D]long`,
    },
    {
        key: 'fount', tittel: 'Come, Thou Fount of Every Blessing', artist: 'Robert Robinson', toneart: 'D', tempo: 92, takt: '3/4',
        tekst: `{comment: {v} 1}
[D]Come, Thou Fount of [G]every [D]blessing
Tune my heart to [A]sing Thy [D]grace
Streams of mercy, [G]never [D]ceasing
Call for songs of [A]loudest [D]praise
[A]Teach me some me[D]lodious sonnet
[A]Sung by flaming [D]tongues above
[D]Praise the mount! I'm [G]fixed up[D]on it
Mount of Thy re[A]deeming [D]love`,
    },
];

const TEKST = {
    nb: {
        kirke: 'Nordbyen kirke',
        undertekst: 'Møteplanlegging',
        seksjon: { v: 'Vers', r: 'Refreng' },
        roller: [
            { key: 'moteleder', navn: 'Møteleder' },
            { key: 'lyd', navn: 'Lyd' },
            { key: 'lys', navn: 'Lys' },
            { key: 'propresenter', navn: 'ProPresenter' },
            { key: 'vert', navn: 'Vertskap' },
            { key: 'vokal', navn: 'Vokal', musiker: true },
            { key: 'gitar', navn: 'Gitar', musiker: true },
            { key: 'keys', navn: 'Keys', musiker: true },
            { key: 'bass', navn: 'Bass', musiker: true },
            { key: 'trommer', navn: 'Trommer', musiker: true },
            { key: 'sondagsskole', navn: 'Søndagsskole', gruppe: 'sondagsskole' },
            { key: 'kjokken', navn: 'Kjøkken', mat: true },
        ],
        gudstjeneste: 'Gudstjeneste',
        familie: 'Familiegudstjeneste',
        velkommen: 'Velkommen og kunngjøringer',
        velkommenNotat: 'Møtelederen ønsker velkommen',
        lovsang: 'Lovsang',
        lovsangNotat: 'Lovsangslederen velger sangene',
        bonn: 'Bønn',
        tale: 'Tale',
        taler: ['«Sett»', '«Brød for i dag»', '«Lys i mørket»', '«Veien hjem»', '«Nåde over nåde»', '«Ikke alene»', '«Et nytt kapittel»'],
        taleNotat: 'Lysbildene ligger i ProPresenter.',
        nattverd: 'Nattverd',
        nattverdNotat: 'Fire stasjoner',
        velsignelse: 'Velsignelse',
        mal: { navn: 'Vanlig søndag', notat: 'Utgangspunktet for en vanlig gudstjeneste' },
        sang: 'Sang',
        besok: ['Voksne', 'Barn'],
        kjokken: ['Sette på kaffe', 'Dekke på bord', 'Rydde og vaske opp'],
        meny: 'Kaffe og boller',
        // Intercom (v1.85): den første er åpen for alle, de to andre bare for dem som er lagt til (`intercomMedlemmer`).
        intercom: ['Produksjon', 'Lyd', 'Lys'],
        chat: [
            ['mari', 'Husk at vi har nattverd i dag — fire stasjoner.'],
            ['sander', 'Skal bli. Jeg kommer 10:00 og rigger lyd.'],
            ['amalie', 'Bandet øver 09:30 i salen.'],
            ['ingrid', '@Ola Nordby har du lysbildene klare til talen?'],
            ['ola', 'Ja, alt ligger i ProPresenter 👍'],
        ],
    },
    en: {
        kirke: 'Nordbyen Church',
        undertekst: 'Service planning',
        seksjon: { v: 'Verse', r: 'Chorus' },
        roller: [
            { key: 'moteleder', navn: 'Service leader' },
            { key: 'lyd', navn: 'Sound' },
            { key: 'lys', navn: 'Lighting' },
            { key: 'propresenter', navn: 'ProPresenter' },
            { key: 'vert', navn: 'Welcome team' },
            { key: 'vokal', navn: 'Vocals', musiker: true },
            { key: 'gitar', navn: 'Guitar', musiker: true },
            { key: 'keys', navn: 'Keys', musiker: true },
            { key: 'bass', navn: 'Bass', musiker: true },
            { key: 'trommer', navn: 'Drums', musiker: true },
            { key: 'sondagsskole', navn: 'Sunday school', gruppe: 'sondagsskole' },
            { key: 'kjokken', navn: 'Kitchen', mat: true },
        ],
        gudstjeneste: 'Sunday Service',
        familie: 'Family Service',
        velkommen: 'Welcome and announcements',
        velkommenNotat: 'The service leader opens',
        lovsang: 'Worship',
        lovsangNotat: 'The worship leader chooses the songs',
        bonn: 'Prayer',
        tale: 'Talk',
        taler: ['“Being Seen”', '“Daily Bread”', '“Light in the Dark”', '“The Way Home”', '“Grace upon Grace”', '“Not Alone”', '“A New Chapter”'],
        taleNotat: 'Slides are in ProPresenter.',
        nattverd: 'Communion',
        nattverdNotat: 'Four stations',
        velsignelse: 'Blessing',
        mal: { navn: 'Ordinary Sunday', notat: 'The starting point for an ordinary service' },
        sang: 'Song',
        besok: ['Adults', 'Children'],
        kjokken: ['Start the coffee', 'Set the tables', 'Clear up and wash up'],
        meny: 'Coffee and buns',
        intercom: ['Production', 'Sound', 'Lighting'],
        chat: [
            ['mari', 'Remember we have communion today — four stations.'],
            ['sander', 'Will do. I will arrive at 10:00 to set up sound.'],
            ['amalie', 'The band rehearses at 09:30 in the hall.'],
            ['ingrid', '@Ola Nordby do you have the slides ready for the talk?'],
            ['ola', 'Yes, everything is in ProPresenter 👍'],
        ],
    },
};

/**
 * Hvem som står på hva en gitt søndag. `uke` = 0 er førstkommende søndag, negative
 * er de som har vært. Lengre fram står noen roller tomme med vilje, så matrisen og
 * «Foreslå bemanning» har noe å vise.
 */
function bemanning(uke) {
    const partall = uke % 2 === 0;
    const plan = {
        moteleder: [partall ? 'jonas' : 'mari'],
        lyd: [partall ? 'sander' : 'lars'],
        propresenter: ['ola'],
        vert: partall ? ['ingrid', 'kari'] : ['kari'],
        vokal: [partall ? 'amalie' : 'nora'],
        gitar: ['erik'],
        keys: ['sofie'],
        bass: ['martin'],
        trommer: ['thomas'],
        sondagsskole: ['emma'],
        kjokken: partall ? ['per', 'hanne'] : ['hanne'],
    };
    if (uke <= 1) plan.lys = ['henrik'];
    if (uke >= 2) { delete plan.propresenter; delete plan.trommer; }
    if (uke >= 3) delete plan.vert;
    return plan;
}

module.exports = { PERSONAS, PERSONER, SANGER, TEKST, INTERCOM_MEDLEMMER, bemanning };
