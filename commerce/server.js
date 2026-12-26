const express = require('express');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { randomBytes, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { v4: uuidv4 } = require('uuid');
const { promisify } = require('node:util');
const morgan = require('morgan');
const cors = require('cors');
const path = require('node:path');
const {
  calculateEta,
  effectiveOrderLimit,
  invalidateUserPreviews,
} = require('./commerce');
require('dotenv').config({ path: path.join(__dirname, '..', 'api', '.env') });

const scrypt = promisify(scryptCallback);
const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const CITY_COORDINATES = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};
// Database connection
const db = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/twiggy',
  max: 2,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
});

db.on('error', err => console.error('Unexpected PostgreSQL pool error:', err));

// Middleware
app.use(express.json());
app.use(cors());
app.use(morgan('dev'));

// Auth middleware
const authenticateToken = (req, res, next) => {
  if (!JWT_SECRET) {
    return res.status(503).json({ error: 'Authentication is not configured' });
  }
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  jwt.verify(token, JWT_SECRET, async (err, claims) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token' });
    if (!claims.userId) return res.status(403).json({ error: 'Invalid token claims' });

    try {
      const result = await db.query(
        `SELECT id, diet_type, allergens, default_budget, city, address, lat, lng
         FROM users WHERE id = $1`,
        [claims.userId]
      );
      if (result.rows.length === 0) {
        return res.status(403).json({ error: 'User no longer exists' });
      }

      const user = result.rows[0];
      req.user = {
        ...claims,
        userId: user.id,
        diet: user.diet_type,
        allergens: (user.allergens || []).map(normalizeAllergen),
        budget: user.default_budget,
        city: user.city,
        address: user.address,
        lat: user.lat,
        lng: user.lng,
      };
      next();
    } catch (error) {
      console.error('Authentication profile lookup error:', error);
      res.status(503).json({ error: 'Could not validate account profile' });
    }
  });
};

const requireJwtSecret = (req, res, next) => {
  if (!JWT_SECRET) {
    return res.status(503).json({ error: 'Authentication is not configured' });
  }
  next();
};

function getUserCoordinates(user) {
  if (Number.isFinite(user.lat) && Number.isFinite(user.lng)) {
    return { lat: user.lat, lng: user.lng };
  }

  return CITY_COORDINATES[String(user.city || '').toLowerCase()] || null;
}

function normalizeAllergen(allergen) {
  const normalized = String(allergen || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const aliases = { peanuts: 'peanut', tree_nuts: 'tree_nut', nuts: 'tree_nut', soya: 'soy' };
  return aliases[normalized] || normalized;
}

function allergenExclusionSql(placeholderList) {
  return `NOT EXISTS (
    SELECT 1
    FROM unnest(COALESCE(d.allergens, ARRAY[]::text[])) AS allergen(value)
    WHERE CASE regexp_replace(LOWER(TRIM(allergen.value)), '[[:space:]-]+', '_', 'g')
      WHEN 'peanuts' THEN 'peanut'
      WHEN 'tree_nuts' THEN 'tree_nut'
      WHEN 'nuts' THEN 'tree_nut'
      WHEN 'soya' THEN 'soy'
      ELSE regexp_replace(LOWER(TRIM(allergen.value)), '[[:space:]-]+', '_', 'g')
    END = ANY(ARRAY[${placeholderList}]::text[])
  )`;
}

function dishRestrictionError(dish, user) {
  if (user.diet === 'jain' && !dish.jain_friendly) return 'Dish is not Jain-friendly';
  if (user.diet === 'veg' && dish.veg_type !== 'veg') return 'Dish is not vegetarian';
  if (user.diet === 'eggetarian' && !['veg', 'egg'].includes(dish.veg_type)) {
    return 'Dish contains non-vegetarian ingredients';
  }

  const dishAllergens = new Set((dish.allergens || []).map(normalizeAllergen));
  if ((user.allergens || []).some(allergen => dishAllergens.has(normalizeAllergen(allergen)))) {
    return 'Dish contains your allergens';
  }
  return null;
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derivedKey = await scrypt(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${derivedKey.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  const [algorithm, saltHex, hashHex] = (storedHash || '').split(':');
  if (algorithm !== 'scrypt' || !/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(hashHex)) {
    return false;
  }

  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(expected, actual);
}

// ==================== AUTH & EVAL TOKEN ====================

// Mandatory test endpoint: POST /api/eval/token
app.post('/api/eval/token', requireJwtSecret, async (req, res) => {
  try {
    const { diet, allergens, city, budget, address, lat, lng } = req.body || {};

    if (!diet || typeof city !== 'string' || !city.trim() ||
        !Number.isInteger(budget) || budget < 1 ||
        (allergens !== undefined && (!Array.isArray(allergens) || allergens.some(a => typeof a !== 'string'))) ||
        (address !== undefined && typeof address !== 'string') ||
        (lat !== undefined && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
        (lng !== undefined && (!Number.isFinite(lng) || lng < -180 || lng > 180)) ||
        ((lat === undefined) !== (lng === undefined))) {
      return res.status(400).json({ error: 'Missing required profile fields: diet, allergens, city, budget' });
    }

    const validDiets = ['veg', 'jain', 'eggetarian', 'nonveg'];
    if (!validDiets.includes(diet)) {
      return res.status(400).json({ error: 'Invalid diet type' });
    }

    const cityName = city.trim();
    const coordinates = getUserCoordinates({ city: cityName, lat, lng }) || { lat: null, lng: null };
    const email = `eval_${uuidv4()}@twiggy.test`;
    const result = await db.query(
      `INSERT INTO users (email, diet_type, allergens, default_budget, city, address, lat, lng)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [email, diet, (allergens || []).map(normalizeAllergen), budget, cityName, address || null, coordinates.lat, coordinates.lng]
    );

    const userId = result.rows[0].id;
    const token = jwt.sign({
      userId,
      isEval: true,
      diet,
      allergens: (allergens || []).map(normalizeAllergen),
      budget,
      city: cityName,
      address: address || null,
      ...coordinates,
    }, JWT_SECRET, { expiresIn: '24h' });

    res.json({ token });
  } catch (err) {
    console.error('Eval token error:', err);
    res.status(500).json({ error: 'Failed to create eval user' });
  }
});

app.delete('/api/eval/user', authenticateToken, async (req, res) => {
  if (req.user.isEval !== true) {
    return res.status(403).json({ error: 'Only evaluation users can be cleaned up here' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.userId]);
    await client.query('DELETE FROM orders WHERE user_id = $1', [req.user.userId]);
    await client.query('DELETE FROM users WHERE id = $1', [req.user.userId]);
    await client.query('COMMIT');
    res.status(204).end();
  } catch (error) {
    await client.query('ROLLBACK').catch(rollbackError => {
      console.error('Eval cleanup rollback error:', rollbackError);
    });
    console.error('Eval user cleanup error:', error);
    res.status(500).json({ error: 'Failed to clean up evaluation user' });
  } finally {
    client.release();
  }
});

// Signup
app.post('/api/auth/signup', requireJwtSecret, async (req, res) => {
  try {
    const { email, password, diet, allergens, city, budget, address, lat, lng } = req.body || {};
    if (typeof email !== 'string' || !email.trim() ||
        typeof password !== 'string' || password.length < 8 ||
        typeof city !== 'string' || !city.trim() ||
        typeof address !== 'string' || !address.trim() ||
        !['veg', 'jain', 'eggetarian', 'nonveg'].includes(diet) ||
        (allergens !== undefined && (!Array.isArray(allergens) || allergens.some(a => typeof a !== 'string'))) ||
        (budget !== undefined && (!Number.isInteger(budget) || budget < 1)) ||
        (lat !== undefined && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
        (lng !== undefined && (!Number.isFinite(lng) || lng < -180 || lng > 180)) ||
        ((lat === undefined) !== (lng === undefined))) {
      return res.status(400).json({ error: 'Invalid signup profile or password' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const cityName = city.trim();
    const coordinates = getUserCoordinates({ city: cityName, lat, lng }) || { lat: null, lng: null };
    const passwordHash = await hashPassword(password);
    const result = await db.query(
      `INSERT INTO users
       (email, password_hash, diet_type, allergens, default_budget, city, address, lat, lng)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [
        normalizedEmail,
        passwordHash,
        diet,
        (allergens || []).map(normalizeAllergen),
        budget || 500,
        cityName,
        address.trim(),
        coordinates.lat,
        coordinates.lng,
      ]
    );
    const token = jwt.sign({
      userId: result.rows[0].id,
      diet,
      allergens: (allergens || []).map(normalizeAllergen),
      budget: budget || 500,
      city: cityName,
      address: address.trim(),
      ...coordinates,
    }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, userId: result.rows[0].id });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Email already exists' });
    res.status(500).json({ error: 'Signup failed' });
  }
});

// Login
app.post('/api/auth/login', requireJwtSecret, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const result = await db.query('SELECT * FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    if (result.rows.length === 0 || !(await verifyPassword(password, result.rows[0].password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = result.rows[0];
    const token = jwt.sign({
      userId: user.id,
      diet: user.diet_type,
      allergens: (user.allergens || []).map(normalizeAllergen),
      budget: user.default_budget,
      city: user.city,
      address: user.address,
      lat: user.lat,
      lng: user.lng,
    }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        diet: user.diet_type,
        city: user.city,
        address: user.address,
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Login failed' });
  }
});

app.get('/api/profile', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT id, email, diet_type, allergens, default_budget, city, address, lat, lng
       FROM users WHERE id = $1`,
      [req.user.userId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'User not found' });

    const profile = result.rows[0];
    res.json({
      id: profile.id,
      email: profile.email,
      diet: profile.diet_type,
      allergens: (profile.allergens || []).map(normalizeAllergen),
      budget: profile.default_budget,
      city: profile.city,
      address: profile.address,
      lat: profile.lat,
      lng: profile.lng,
    });
  } catch (err) {
    console.error('Profile fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

app.patch('/api/profile', authenticateToken, async (req, res) => {
  const body = req.body || {};
  const allowedFields = ['diet', 'allergens', 'budget', 'city', 'address', 'lat', 'lng'];
  const hasChanges = allowedFields.some(field => Object.prototype.hasOwnProperty.call(body, field));
  if (!hasChanges) return res.status(400).json({ error: 'At least one profile field is required' });

  if ((body.diet !== undefined && !['veg', 'jain', 'eggetarian', 'nonveg'].includes(body.diet)) ||
      (body.allergens !== undefined && (!Array.isArray(body.allergens) || body.allergens.some(a => typeof a !== 'string'))) ||
      (body.budget !== undefined && (!Number.isInteger(body.budget) || body.budget < 1)) ||
      (body.city !== undefined && (typeof body.city !== 'string' || !body.city.trim())) ||
      (body.address !== undefined && (typeof body.address !== 'string' || !body.address.trim())) ||
      (body.lat !== undefined && (!Number.isFinite(body.lat) || body.lat < -90 || body.lat > 90)) ||
      (body.lng !== undefined && (!Number.isFinite(body.lng) || body.lng < -180 || body.lng > 180)) ||
      ((body.lat === undefined) !== (body.lng === undefined))) {
    return res.status(400).json({ error: 'Invalid profile fields' });
  }

  try {
    const currentResult = await db.query(
      `SELECT id, email, diet_type, allergens, default_budget, city, address, lat, lng
       FROM users WHERE id = $1`,
      [req.user.userId]
    );
    if (currentResult.rows.length === 0) return res.status(404).json({ error: 'User not found' });

    const current = currentResult.rows[0];
    const city = body.city === undefined ? current.city : body.city.trim();
    let coordinates = { lat: current.lat, lng: current.lng };
    if (body.lat !== undefined) {
      coordinates = { lat: body.lat, lng: body.lng };
    } else if (body.city !== undefined && city.toLowerCase() !== String(current.city).toLowerCase()) {
      coordinates = getUserCoordinates({ city }) || { lat: null, lng: null };
    }

    await invalidateUserPreviews(req.user.userId, db);
    const result = await db.query(
      `UPDATE users
       SET diet_type = $1, allergens = $2, default_budget = $3, city = $4,
           address = $5, lat = $6, lng = $7
       WHERE id = $8
       RETURNING id, email, diet_type, allergens, default_budget, city, address, lat, lng`,
      [
        body.diet === undefined ? current.diet_type : body.diet,
        body.allergens === undefined ? current.allergens : body.allergens.map(normalizeAllergen),
        body.budget === undefined ? current.default_budget : body.budget,
        city,
        body.address === undefined ? current.address : body.address.trim(),
        coordinates.lat,
        coordinates.lng,
        req.user.userId,
      ]
    );
    const profile = result.rows[0];
    const token = jwt.sign({
      userId: profile.id,
      isEval: req.user.isEval === true,
      diet: profile.diet_type,
      allergens: (profile.allergens || []).map(normalizeAllergen),
      budget: profile.default_budget,
      city: profile.city,
      address: profile.address,
      lat: profile.lat,
      lng: profile.lng,
    }, JWT_SECRET, { expiresIn: req.user.isEval === true ? '24h' : '7d' });

    res.json({
      token,
      profile: {
        id: profile.id,
        email: profile.email,
        diet: profile.diet_type,
        allergens: (profile.allergens || []).map(normalizeAllergen),
        budget: profile.default_budget,
        city: profile.city,
        address: profile.address,
        lat: profile.lat,
        lng: profile.lng,
      },
    });
  } catch (err) {
    console.error('Profile update error:', err);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// ==================== RESTAURANT SEARCH ====================

app.get('/api/restaurants/search', authenticateToken, async (req, res) => {
  try {
    const { cuisine, veg_only, max_price, min_rating, max_eta } = req.query;
    const user = req.user;

    const params = [user.city];
    let paramIndex = 2;

    const dishConditions = [];
    if (user.diet === 'jain') {
      dishConditions.push('d.jain_friendly = true');
    } else if (user.diet === 'veg') {
      dishConditions.push(`d.veg_type = 'veg'`);
    } else if (user.diet === 'eggetarian') {
      dishConditions.push(`d.veg_type IN ('veg', 'egg')`);
    }
    if (veg_only === 'true') {
      dishConditions.push(`d.veg_type = 'veg'`);
    }
    if (user.allergens && user.allergens.length > 0) {
      const allergenPlaceholders = user.allergens.map((_, i) => `$${paramIndex++}`).join(',');
      params.push(...user.allergens);
      dishConditions.push(allergenExclusionSql(allergenPlaceholders));
    }
    if (max_price !== undefined) {
      const priceLimit = Number(max_price);
      if (!Number.isFinite(priceLimit) || priceLimit < 0) {
        return res.status(400).json({ error: 'max_price must be a non-negative number' });
      }
      dishConditions.push(`d.price <= $${paramIndex++}`);
      params.push(priceLimit);
    }
    let query = `
      SELECT r.*,
        (SELECT MIN(d.price) FROM dishes d WHERE d.restaurant_id = r.id) as min_dish_price,
        (SELECT MAX(d.price) FROM dishes d WHERE d.restaurant_id = r.id) as max_dish_price,
        (SELECT MIN(d.prep_minutes) FROM dishes d
         WHERE d.restaurant_id = r.id${dishConditions.length ? ` AND ${dishConditions.join(' AND ')}` : ''}) as min_prep_minutes
      FROM restaurants r
      WHERE r.is_open = true AND LOWER(r.city) = LOWER($1)
    `;
    if (dishConditions.length > 0) {
      query += ` AND EXISTS (
        SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND ${dishConditions.join(' AND ')}
      )`;
    }

    if (cuisine) {
      query += ` AND r.cuisine ILIKE $${paramIndex++}`;
      params.push(`%${cuisine}%`);
    }
    if (min_rating !== undefined) {
      const ratingLimit = Number(min_rating);
      if (!Number.isFinite(ratingLimit) || ratingLimit < 0 || ratingLimit > 5) {
        return res.status(400).json({ error: 'min_rating must be between 0 and 5' });
      }
      query += ` AND r.rating >= $${paramIndex++}`;
      params.push(ratingLimit);
    }

    query += ` ORDER BY r.rating DESC LIMIT 50`;

    const result = await db.query(query, params);
    const userCoordinates = getUserCoordinates(user);
    if (!userCoordinates) {
      return res.status(400).json({ error: 'A delivery location is required to calculate ETA' });
    }
    let restaurants = result.rows
      .filter(restaurant => Number.isFinite(restaurant.lat) && Number.isFinite(restaurant.lng))
      .map(restaurant => ({
        ...restaurant,
        eta: calculateEta(
          Number(restaurant.min_prep_minutes) || 30,
          restaurant.lat,
          restaurant.lng,
          userCoordinates.lat,
          userCoordinates.lng
        ),
      }));

    if (max_eta !== undefined) {
      const etaLimit = Number(max_eta);
      if (!Number.isFinite(etaLimit) || etaLimit < 0) {
        return res.status(400).json({ error: 'max_eta must be a non-negative number' });
      }
      restaurants = restaurants.filter(r => r.eta <= etaLimit);
      restaurants.sort((a, b) => a.eta - b.eta);
    }

    res.json({ restaurants });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Get single restaurant
app.get('/api/restaurants/:id', authenticateToken, async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM restaurants WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Restaurant not found' });
    res.json({ restaurant: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch restaurant' });
  }
});

// ==================== MENU ====================

app.get('/api/restaurants/:id/menu', authenticateToken, async (req, res) => {
  try {
    const user = req.user;
    const { id } = req.params;

    // Check restaurant exists and is open
    const restResult = await db.query(
      'SELECT * FROM restaurants WHERE id = $1 AND LOWER(city) = LOWER($2)',
      [id, user.city]
    );
    if (restResult.rows.length === 0) return res.status(404).json({ error: 'Restaurant not found' });
    const restaurant = restResult.rows[0];
    if (!restaurant.is_open) return res.status(400).json({ error: 'Restaurant is currently closed' });

    // Build dish query with user guardrails
    let query = 'SELECT d.* FROM dishes d WHERE d.restaurant_id = $1';
    const params = [id];
    let paramIndex = 2;

    // Diet filter
    if (user.diet === 'jain') {
      query += ` AND d.jain_friendly = true`;
    } else if (user.diet === 'veg') {
      query += ` AND d.veg_type = 'veg'`;
    } else if (user.diet === 'eggetarian') {
      query += ` AND d.veg_type IN ('veg', 'egg')`;
    }

    // Allergen filter (exclude dishes containing user's allergens)
    if (user.allergens && user.allergens.length > 0) {
      const placeholders = user.allergens.map((_, i) => `$${paramIndex++}`).join(',');
      params.push(...user.allergens);
      query += ` AND ${allergenExclusionSql(placeholders)}`;
    }

    query += ' ORDER BY d.rating DESC';

    const result = await db.query(query, params);
    res.json({ dishes: result.rows, restaurant });
  } catch (err) {
    console.error('Menu error:', err);
    res.status(500).json({ error: 'Failed to fetch menu' });
  }
});

// ==================== CART ====================

// View cart
app.get('/api/cart', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT c.*, d.name, d.price, d.restaurant_id, r.name as restaurant_name
       FROM cart_items c
       JOIN dishes d ON c.dish_id = d.id
       JOIN restaurants r ON d.restaurant_id = r.id
       WHERE c.user_id = $1`,
      [req.user.userId]
    );

    const items = result.rows.map(row => ({
      dish_id: row.dish_id,
      quantity: row.quantity,
      name: row.name,
      price: row.price,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name
    }));

    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    res.json({ items, total });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch cart' });
  }
});

// Add to cart
app.post('/api/cart/add', authenticateToken, async (req, res) => {
  try {
    const { dish_id, quantity } = req.body || {};
    const userId = req.user.userId;

    if (typeof dish_id !== 'string' || !dish_id ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ error: 'dish_id and quantity (1-99) are required' });
    }

    // Verify dish exists and get details
    const dishResult = await db.query(
      `SELECT d.*, r.is_open, r.city
       FROM dishes d JOIN restaurants r ON d.restaurant_id = r.id
       WHERE d.id = $1`,
      [dish_id]
    );
    if (dishResult.rows.length === 0) return res.status(404).json({ error: 'Dish not found' });

    const dish = dishResult.rows[0];
    if (!dish.is_open) return res.status(400).json({ error: 'Restaurant is closed' });
    if (String(dish.city || '').toLowerCase() !== String(req.user.city || '').toLowerCase()) {
      return res.status(400).json({ error: 'Restaurant is outside your delivery city' });
    }

    // GUARDRAILS: Validate against user profile BEFORE adding
    const user = req.user;

    const restrictionError = dishRestrictionError(dish, user);
    if (restrictionError) return res.status(400).json({ error: restrictionError });

    // Check if cart already has items from different restaurant
    const cartResult = await db.query(
      'SELECT d.restaurant_id FROM cart_items c JOIN dishes d ON c.dish_id = d.id WHERE c.user_id = $1 LIMIT 1',
      [userId]
    );

    if (cartResult.rows.length > 0 && cartResult.rows[0].restaurant_id !== dish.restaurant_id) {
      return res.status(400).json({ error: 'Cart contains items from another restaurant. Clear cart first.' });
    }

    await invalidateUserPreviews(userId, db);

    // Upsert cart item
    const cartUpdate = await db.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + $3
       WHERE cart_items.quantity + $3 <= 99
       RETURNING quantity`,
      [userId, dish_id, quantity]
    );
    if (cartUpdate.rows.length === 0) {
      return res.status(400).json({ error: 'Cart item quantity cannot exceed 99' });
    }

    res.json({ success: true, message: 'Added to cart' });
  } catch (err) {
    console.error('Add to cart error:', err);
    res.status(500).json({ error: 'Failed to add to cart' });
  }
});

// Update cart item quantity
app.patch('/api/cart/item/:dishId', authenticateToken, async (req, res) => {
  try {
    const { quantity } = req.body || {};
    const { dishId } = req.params;

    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) {
      return res.status(400).json({ error: 'quantity must be an integer between 0 and 99' });
    }
    await invalidateUserPreviews(req.user.userId, db);
    if (quantity === 0) {
      await db.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [req.user.userId, dishId]);
      return res.json({ success: true, message: 'Item removed' });
    }

    await db.query(
      'UPDATE cart_items SET quantity = $1 WHERE user_id = $2 AND dish_id = $3',
      [quantity, req.user.userId, dishId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update cart' });
  }
});

// Clear cart
app.delete('/api/cart', authenticateToken, async (req, res) => {
  try {
    await invalidateUserPreviews(req.user.userId, db);
    await db.query('DELETE FROM cart_items WHERE user_id = $1', [req.user.userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to clear cart' });
  }
});

// ==================== ORDERS ====================

// Preview order (returns confirmation_id)
app.post('/api/orders/preview', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const user = req.user;

    const cartResult = await db.query(
      `SELECT c.*, d.price, d.name, d.prep_minutes, d.restaurant_id, d.veg_type, d.jain_friendly, d.allergens,
              r.name as restaurant_name, r.city as restaurant_city, r.lat, r.lng, r.is_open
       FROM cart_items c
       JOIN dishes d ON c.dish_id = d.id
       JOIN restaurants r ON d.restaurant_id = r.id
       WHERE c.user_id = $1`,
      [userId]
    );

    if (cartResult.rows.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }

    const items = cartResult.rows;
    if (items.some(item => !item.is_open)) {
      return res.status(400).json({ error: 'Restaurant is currently closed' });
    }
    if (items.some(item => String(item.restaurant_city || '').toLowerCase() !== String(user.city || '').toLowerCase())) {
      return res.status(400).json({ error: 'Restaurant is outside your delivery city' });
    }
    if (items.some(item => item.restaurant_id !== items[0].restaurant_id)) {
      return res.status(400).json({ error: 'Cart cannot contain items from multiple restaurants' });
    }
    const restrictionError = items.map(item => dishRestrictionError(item, user)).find(Boolean);
    if (restrictionError) return res.status(400).json({ error: restrictionError });
    const restaurantId = items[0].restaurant_id;
    const restaurant = {
      id: items[0].restaurant_id,
      name: items[0].restaurant_name,
      lat: items[0].lat,
      lng: items[0].lng
    };

    const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const deliveryFee = 30; // Fixed for simplicity
    const total = subtotal + deliveryFee;
    const maxTotalResult = effectiveOrderLimit((req.body || {}).max_total);
    if (maxTotalResult.error) return res.status(400).json({ error: maxTotalResult.error });
    const maxTotal = maxTotalResult.limit;
    if (maxTotal !== undefined && total > maxTotal) {
      return res.status(400).json({
        error: 'Order total exceeds the requested maximum',
        total,
        max_total: maxTotal,
        budget_exceeded: true,
      });
    }

    const userCoordinates = getUserCoordinates(user);
    if (!userCoordinates || !Number.isFinite(restaurant.lat) || !Number.isFinite(restaurant.lng)) {
      return res.status(400).json({ error: 'Unable to calculate delivery ETA for this order' });
    }
    const prepMinutes = Math.max(...items.map(item => Number(item.prep_minutes) || 30));
    const eta = calculateEta(
      prepMinutes,
      restaurant.lat,
      restaurant.lng,
      userCoordinates.lat,
      userCoordinates.lng
    );

    const confirmationId = uuidv4();

    await invalidateUserPreviews(userId, db);
    await db.query(
      `INSERT INTO orders (id, user_id, status, total_amount, confirmation_id, restaurant_id, items)
       VALUES ($1, $2, 'PREVIEW', $3, $4, $5, $6)`,
      [uuidv4(), userId, total, confirmationId, restaurantId, JSON.stringify(items)]
    );

    res.json({
      confirmation_id: confirmationId,
      items: items.map(i => ({ name: i.name, quantity: i.quantity, price: i.price })),
      subtotal,
      delivery_fee: deliveryFee,
      total,
      requires_confirmation: total > 2000,
      eta_minutes: eta,
      restaurant: restaurant.name,
      expires_in: '10 minutes'
    });
  } catch (err) {
    console.error('Preview error:', err);
    res.status(500).json({ error: 'Failed to preview order' });
  }
});

// Place order (requires confirmation_id from preview)
app.post('/api/orders/place', authenticateToken, async (req, res) => {
  const client = await db.connect();
  try {
    const { confirmation_id } = req.body || {};
    const userId = req.user.userId;

    if (!confirmation_id) {
      return res.status(400).json({ error: 'confirmation_id required' });
    }

    await client.query('BEGIN');
    const previewResult = await client.query(
      `SELECT * FROM orders
       WHERE user_id = $1 AND confirmation_id = $2 AND status = 'PREVIEW'
       FOR UPDATE`,
      [userId, confirmation_id]
    );

    if (previewResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid or expired confirmation ID' });
    }

    const preview = previewResult.rows[0];

    const createdAt = new Date(preview.created_at);
    const now = new Date();
    if ((now - createdAt) / 1000 / 60 >= 10) {
      await client.query('DELETE FROM orders WHERE id = $1', [preview.id]);
      await client.query('COMMIT');
      return res.status(400).json({ error: 'Confirmation ID expired' });
    }

    const restaurantResult = await client.query(
      'SELECT is_open FROM restaurants WHERE id = $1',
      [preview.restaurant_id]
    );
    if (restaurantResult.rows.length === 0 || !restaurantResult.rows[0].is_open) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Restaurant is currently closed' });
    }

    const orderId = preview.id;
    await client.query(
      `UPDATE orders SET status = 'PLACED', confirmation_id = NULL, created_at = NOW()
       WHERE id = $1 AND status = 'PREVIEW'`,
      [orderId]
    );

    await client.query(
      "DELETE FROM orders WHERE user_id = $1 AND status = 'PREVIEW'",
      [userId]
    );
    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
    await client.query('COMMIT');

    res.json({
      order_id: orderId,
      status: 'PLACED',
      message: 'Order placed successfully',
      total: preview.total_amount
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(rollbackError => {
      console.error('Place order rollback error:', rollbackError);
    });
    console.error('Place order error:', err);
    res.status(500).json({ error: 'Failed to place order' });
  } finally {
    client.release();
  }
});

// Track order
app.get('/api/orders/:id/track', authenticateToken, async (req, res) => {
  try {
    await advanceOrderLifecycle(req.user.userId, req.params.id);
    const result = await db.query(
      'SELECT * FROM orders WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.userId]
    );

    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });

    const order = result.rows[0];
    res.json({
      order_id: order.id,
      status: order.status,
      total: order.total_amount,
      created_at: order.created_at
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to track order' });
  }
});

// Cancel order (only if PLACED or ACCEPTED)
app.post('/api/orders/:id/cancel', authenticateToken, async (req, res) => {
  try {
    await advanceOrderLifecycle(req.user.userId, req.params.id);
    const cancelled = await db.query(
      `UPDATE orders SET status = 'CANCELLED'
       WHERE id = $1 AND user_id = $2 AND status IN ('PLACED', 'ACCEPTED')
       RETURNING id`,
      [req.params.id, req.user.userId]
    );

    if (cancelled.rows.length > 0) {
      return res.json({ success: true, message: 'Order cancelled' });
    }
    const existing = await db.query(
      'SELECT status FROM orders WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.userId]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    if (!['PLACED', 'ACCEPTED'].includes(existing.rows[0].status)) {
      return res.status(400).json({ error: 'Order cannot be cancelled at this stage' });
    }

    res.status(409).json({ error: 'Order status changed; retry cancellation if still eligible' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to cancel order' });
  }
});

// Get user order history
app.get('/api/orders', authenticateToken, async (req, res) => {
  try {
    await advanceOrderLifecycle(req.user.userId);
    const result = await db.query(
      'SELECT * FROM orders WHERE user_id = $1 AND status != $2 ORDER BY created_at DESC',
      [req.user.userId, 'PREVIEW']
    );
    res.json({ orders: result.rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

app.get('/api/preferences', authenticateToken, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT id, status, created_at, restaurant_id, items
       FROM orders
       WHERE user_id = $1 AND status NOT IN ('PREVIEW', 'CANCELLED')
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.userId]
    );
    const favorites = new Map();
    const recentOrders = result.rows.map(order => {
      const items = Array.isArray(order.items) ? order.items : [];
      for (const item of items) {
        const key = `${item.restaurant_id}:${item.dish_id}`;
        const favorite = favorites.get(key) || {
          dish_id: item.dish_id,
          name: item.name,
          restaurant_id: item.restaurant_id,
          restaurant_name: item.restaurant_name,
          order_count: 0,
          quantity_ordered: 0,
          last_order_at: order.created_at,
        };
        favorite.order_count += 1;
        favorite.quantity_ordered += Number(item.quantity) || 0;
        if (new Date(order.created_at) > new Date(favorite.last_order_at)) {
          favorite.last_order_at = order.created_at;
        }
        favorites.set(key, favorite);
      }
      return {
        order_id: order.id,
        status: order.status,
        created_at: order.created_at,
        restaurant_id: order.restaurant_id,
        items: items.map(({ dish_id, name, restaurant_id, restaurant_name, quantity, price }) => ({
          dish_id,
          name,
          restaurant_id,
          restaurant_name,
          quantity,
          price,
        })),
      };
    });

    res.json({
      favorites: [...favorites.values()].sort((a, b) =>
        b.order_count - a.order_count ||
        b.quantity_ordered - a.quantity_ordered ||
        new Date(b.last_order_at) - new Date(a.last_order_at)
      ),
      recent_orders: recentOrders,
    });
  } catch (err) {
    console.error('Preference fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch order preferences' });
  }
});

// ==================== ORDER SIMULATOR ====================

async function advanceOrderLifecycle(userId, orderId = null) {
  await db.query(
    `UPDATE orders
     SET status = CASE
       WHEN created_at <= NOW() - INTERVAL '25 minutes' THEN 'DELIVERED'
       WHEN created_at <= NOW() - INTERVAL '15 minutes' THEN 'OUT_FOR_DELIVERY'
       WHEN created_at <= NOW() - INTERVAL '7 minutes' THEN 'PREPARING'
       WHEN created_at <= NOW() - INTERVAL '2 minutes' THEN 'ACCEPTED'
       ELSE 'PLACED'
     END
     WHERE user_id = $1
       AND ($2::uuid IS NULL OR id = $2::uuid)
       AND status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')
       AND status IS DISTINCT FROM CASE
         WHEN created_at <= NOW() - INTERVAL '25 minutes' THEN 'DELIVERED'
         WHEN created_at <= NOW() - INTERVAL '15 minutes' THEN 'OUT_FOR_DELIVERY'
         WHEN created_at <= NOW() - INTERVAL '7 minutes' THEN 'PREPARING'
         WHEN created_at <= NOW() - INTERVAL '2 minutes' THEN 'ACCEPTED'
         ELSE 'PLACED'
       END`,
    [userId, orderId]
  );
}

// ==================== HEALTH ====================

app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', database: 'connected', timestamp: new Date().toISOString() });
  } catch (err) {
    console.error('Health check database error:', err);
    res.status(503).json({ status: 'unavailable', database: 'disconnected' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Twiggy Commerce API running on http://localhost:${PORT}`);
  });
}

module.exports = app;
module.exports.db = db;