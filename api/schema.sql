-- Database Schema for Twiggy Commerce

CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash TEXT,
    diet_type VARCHAR(20) NOT NULL,
    allergens TEXT[],
    default_budget INT NOT NULL,
    city VARCHAR(50) NOT NULL,
    address TEXT,
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS address TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;

CREATE TABLE IF NOT EXISTS restaurants (
    id VARCHAR(10) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    city VARCHAR(50),
    cuisine VARCHAR(50),
    description TEXT,
    is_open BOOLEAN DEFAULT true,
    rating FLOAT DEFAULT 4.0,
    open_hours VARCHAR(50),
    price_band INT DEFAULT 2,
    lat FLOAT,
    lng FLOAT
);

ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS rating FLOAT DEFAULT 4.0;
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS open_hours VARCHAR(50);
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS price_band INT DEFAULT 2;

CREATE TABLE IF NOT EXISTS dishes (
    id VARCHAR(10) PRIMARY KEY,
    restaurant_id VARCHAR(10) REFERENCES restaurants(id),
    name VARCHAR(255) NOT NULL,
    veg_type VARCHAR(20),
    jain_friendly BOOLEAN,
    price INT,
    allergens TEXT[],
    spice_level INT DEFAULT 1,
    prep_minutes INT DEFAULT 20,
    rating FLOAT DEFAULT 4.0
);

ALTER TABLE dishes ADD COLUMN IF NOT EXISTS spice_level INT DEFAULT 1;
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS prep_minutes INT DEFAULT 20;
ALTER TABLE dishes ADD COLUMN IF NOT EXISTS rating FLOAT DEFAULT 4.0;

CREATE TABLE IF NOT EXISTS cart_items (
    user_id UUID REFERENCES users(id),
    dish_id VARCHAR(10) REFERENCES dishes(id),
    quantity INT NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id),
    status VARCHAR(20) DEFAULT 'PLACED',
    total_amount INT,
    confirmation_id VARCHAR(50),
    restaurant_id VARCHAR(10) REFERENCES restaurants(id),
    items JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS genie_sessions (
    session_id UUID PRIMARY KEY,
    token_fingerprint VARCHAR(64) NOT NULL,
    session_data JSONB NOT NULL,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS genie_sessions_expires_at_idx
    ON genie_sessions (expires_at);