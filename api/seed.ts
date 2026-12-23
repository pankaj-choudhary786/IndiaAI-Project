import fs from 'fs';
import path from 'path';
import { Client } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const client = new Client({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/twiggy',
});

async function seed() {
  await client.connect();
  console.log('Connected to database.');

  const restaurants = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/twiggy_genie_v1/restaurants.json'), 'utf-8'));
  const dishes = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/twiggy_genie_v1/dishes.json'), 'utf-8'));

  // Seed Restaurants
  for (const r of restaurants) {
    await client.query(
      'INSERT INTO restaurants (id, name, city, cuisine, is_open, lat, lng) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING',
      [r.id, r.name, r.city, r.cuisine, r.is_open, r.lat, r.lng]
    );
  }
  console.log('Restaurants seeded.');

  // Seed Dishes
  for (const d of dishes) {
    // Ensure allergens is a properly formatted array for Postgres
    const allergens = Array.isArray(d.allergens) ? d.allergens : (d.allergens ? d.allergens.split(';') : []);

    await client.query(
      'INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, price, allergens) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING',
      [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly, d.price, allergens]
    );
  }
  console.log('Dishes seeded.');

  await client.end();
}

seed().catch(console.error);
