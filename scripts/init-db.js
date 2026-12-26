const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', 'api', '.env') });

const client = new Client({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/twiggy',
});

async function init() {
  try {
    await client.connect();
    const schema = fs.readFileSync(path.join(__dirname, '..', 'api', 'schema.sql'), 'utf8');
    await client.query(schema);
    console.log('Twiggy schema is initialized.');
  } finally {
    await client.end();
  }
}

init().catch(error => {
  console.error('Database initialization failed:', error);
  process.exitCode = 1;
});
