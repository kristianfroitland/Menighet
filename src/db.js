const mysql = require('mysql2/promise');
const { config } = require('./config');

const pool = mysql.createPool({
    host: config.db.host,
    port: config.db.port,
    user: config.db.bruker,
    password: config.db.passord,
    database: config.db.navn,
    waitForConnections: true,
    connectionLimit: 10,
    dateStrings: true, // DATE/TIME/DATETIME som 'YYYY-MM-DD'/'HH:MM:SS'-strenger, ikke JS Date-objekter
});

module.exports = { pool };
