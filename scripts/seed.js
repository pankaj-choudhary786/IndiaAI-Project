const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { resolveDatasetDir } = require('../dataset');
require('dotenv').config({ path: path.join(__dirname, '..', 'api', '.env') });

const client = new Client({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/twiggy',
});

async function seed() {
  await client.connect();
  console.log('Connected to database.');

  const datasetDir = resolveDatasetDir();
  const restaurants = JSON.parse(fs.readFileSync(path.join(datasetDir, 'restaurants.json'), 'utf-8'));
  const dishes = JSON.parse(fs.readFileSync(path.join(datasetDir, 'dishes.json'), 'utf-8'));

  // Seed Restaurants
  for (const r of restaurants) {
    await client.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, is_open, rating, open_hours, price_band, lat, lng)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO NOTHING`,
      [r.id, r.name, r.city, r.cuisine, r.description, r.is_open, r.rating, r.open_hours, r.price_band, r.lat, r.lng]
    );
  }
  console.log('Restaurants seeded.');

  // Seed Dishes
  for (const d of dishes) {
    const allergens = Array.isArray(d.allergens) ? d.allergens : (d.allergens ? d.allergens.split(';') : []);

    await client.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, price, allergens, spice_level, prep_minutes, rating)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO NOTHING`,
      [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.price, allergens, d.spice_level, d.prep_minutes, d.rating]
    );
  }
  console.log('Dishes seeded.');

  await client.end();
}

seed()
  .catch(error => {
    console.error('Dataset seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(() => client.end());
