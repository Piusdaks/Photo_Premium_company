-- ============================================================
-- VAULTX — PostgreSQL Database Schema
-- Version: 1.0
-- Run this against a fresh PostgreSQL database
-- psql -U vaultx -d vaultx_db -f schema.sql
-- ============================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- ENUM TYPES
-- ============================================================

CREATE TYPE user_role AS ENUM ('user', 'admin');
CREATE TYPE content_tier AS ENUM ('basic', 'advanced', 'premium');
CREATE TYPE payment_gateway AS ENUM ('stripe', 'binance');
CREATE TYPE payment_status AS ENUM ('pending', 'confirmed', 'failed', 'refunded');

-- ============================================================
-- TABLE: users
-- ============================================================
CREATE TABLE users (
    id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name          VARCHAR(100) NOT NULL,
    email         VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role          user_role NOT NULL DEFAULT 'user',
    is_active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role);

-- ============================================================
-- TABLE: content_items
-- ============================================================
CREATE TABLE content_items (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title       VARCHAR(255) NOT NULL,
    description TEXT,
    tier        content_tier NOT NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_content_tier ON content_items(tier);
CREATE INDEX idx_content_active ON content_items(is_active);

-- ============================================================
-- TABLE: content_levels
-- Each content item has 1–N levels, each with its own price
-- ============================================================
CREATE TABLE content_levels (
    id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    content_id   UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
    level_number INTEGER NOT NULL CHECK (level_number >= 1),
    name         VARCHAR(255) NOT NULL,
    description  TEXT,
    price        NUMERIC(10,2) NOT NULL CHECK (price >= 0),
    media_url    TEXT,                 -- S3/R2 object URL
    is_active    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(content_id, level_number)  -- no duplicate level numbers per content
);

CREATE INDEX idx_levels_content ON content_levels(content_id);
CREATE INDEX idx_levels_active ON content_levels(is_active);

-- ============================================================
-- TABLE: purchases
-- One row per payment attempt; confirmed ones unlock access
-- ============================================================
CREATE TABLE purchases (
    id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content_id              UUID NOT NULL REFERENCES content_items(id),
    level_id                UUID NOT NULL REFERENCES content_levels(id),
    payment_method          payment_gateway NOT NULL,
    amount                  NUMERIC(10,2) NOT NULL,
    status                  payment_status NOT NULL DEFAULT 'pending',
    external_transaction_id VARCHAR(500),   -- Stripe session ID / Binance prepay ID
    expires_at              TIMESTAMPTZ,    -- set after confirmation
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_purchases_user ON purchases(user_id);
CREATE INDEX idx_purchases_status ON purchases(status);
CREATE INDEX idx_purchases_external ON purchases(external_transaction_id);

-- ============================================================
-- TABLE: user_access
-- Active time-limited access grants per user+content+level
-- ============================================================
CREATE TABLE user_access (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content_id  UUID NOT NULL REFERENCES content_items(id),
    level_id    UUID NOT NULL REFERENCES content_levels(id),
    purchase_id UUID REFERENCES purchases(id),
    expires_at  TIMESTAMPTZ NOT NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    granted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_access_user ON user_access(user_id);
CREATE INDEX idx_access_lookup ON user_access(user_id, content_id, level_id, is_active);
CREATE INDEX idx_access_expiry ON user_access(expires_at) WHERE is_active = TRUE;

-- ============================================================
-- TABLE: payment_events
-- Audit log for every webhook event received
-- ============================================================
CREATE TABLE payment_events (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    gateway     payment_gateway NOT NULL,
    event_type  VARCHAR(100) NOT NULL,
    external_id VARCHAR(500) NOT NULL,
    payload     JSONB NOT NULL,
    processed   BOOLEAN NOT NULL DEFAULT FALSE,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_events_gateway ON payment_events(gateway);
CREATE INDEX idx_events_external ON payment_events(external_id);
CREATE INDEX idx_events_processed ON payment_events(processed);

-- ============================================================
-- FUNCTION: auto-update updated_at timestamp
-- ============================================================
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER content_updated_at
    BEFORE UPDATE ON content_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ============================================================
-- FUNCTION: expire_old_access()
-- Run this via pg_cron or a scheduled NestJS task
-- e.g. SELECT cron.schedule('expire-access', '*/15 * * * *',
--             'SELECT expire_old_access()');
-- ============================================================
CREATE OR REPLACE FUNCTION expire_old_access()
RETURNS INTEGER AS $$
DECLARE
    affected INTEGER;
BEGIN
    UPDATE user_access
    SET    is_active = FALSE
    WHERE  expires_at < NOW()
    AND    is_active = TRUE;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN affected;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- VIEW: active_access_view
-- Useful for admin dashboards
-- ============================================================
CREATE VIEW active_access_view AS
SELECT
    ua.id,
    u.name  AS user_name,
    u.email AS user_email,
    ci.title AS content_title,
    ci.tier,
    cl.level_number,
    cl.name AS level_name,
    ua.expires_at,
    ua.granted_at,
    p.payment_method,
    p.amount
FROM user_access ua
JOIN users         u  ON u.id  = ua.user_id
JOIN content_items ci ON ci.id = ua.content_id
JOIN content_levels cl ON cl.id = ua.level_id
LEFT JOIN purchases p ON p.id  = ua.purchase_id
WHERE ua.is_active = TRUE
  AND ua.expires_at > NOW();

-- ============================================================
-- VIEW: revenue_summary
-- ============================================================
CREATE VIEW revenue_summary AS
SELECT
    ci.tier,
    ci.title,
    cl.name        AS level_name,
    cl.price,
    COUNT(p.id)    AS purchase_count,
    SUM(p.amount)  AS total_revenue
FROM purchases p
JOIN content_items ci ON ci.id = p.content_id
JOIN content_levels cl ON cl.id = p.level_id
WHERE p.status = 'confirmed'
GROUP BY ci.tier, ci.title, cl.name, cl.price
ORDER BY total_revenue DESC;

-- ============================================================
-- SEED DATA — Admin user + sample content
-- ============================================================

-- Admin user (password: admin123  — change immediately in production!)
INSERT INTO users (name, email, password_hash, role) VALUES (
    'Admin',
    'admin@vaultx.com',
    -- bcrypt hash of 'admin123' with 12 rounds
    '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewYpR5nUPLODPLYy',
    'admin'
);

-- Sample content: Basic tier
WITH c AS (
    INSERT INTO content_items (title, description, tier)
    VALUES ('Ferrari F40', 'The iconic 1987 Ferrari supercar.', 'basic')
    RETURNING id
)
INSERT INTO content_levels (content_id, level_number, name, description, price, media_url)
SELECT c.id, l.lvl, l.name, l.desc, l.price, l.url
FROM c, (VALUES
    (1, 'Tire View',     'Close-up of the F40 wheels and tires.', 4.99,  'https://your-bucket.s3.amazonaws.com/f40/level1.jpg'),
    (2, 'Front View',    'Full front fascia of the Ferrari F40.', 6.99,  'https://your-bucket.s3.amazonaws.com/f40/level2.jpg'),
    (3, 'Full Exterior', 'Complete exterior walkthrough.',         9.99,  'https://your-bucket.s3.amazonaws.com/f40/level3.jpg'),
    (4, 'Interior',      'Cockpit and interior in full detail.',   12.99, 'https://your-bucket.s3.amazonaws.com/f40/level4.jpg')
) AS l(lvl, name, desc, price, url);

-- Sample content: Advanced tier
WITH c AS (
    INSERT INTO content_items (title, description, tier)
    VALUES ('Lamborghini Countach', 'The legendary wedge supercar.', 'advanced')
    RETURNING id
)
INSERT INTO content_levels (content_id, level_number, name, description, price, media_url)
SELECT c.id, l.lvl, l.name, l.desc, l.price, l.url
FROM c, (VALUES
    (1, 'Wheel Detail', 'Iconic Countach alloy wheels.',     14.99, 'https://your-bucket.s3.amazonaws.com/countach/level1.jpg'),
    (2, 'Profile Shot', 'Classic side profile.',             19.99, 'https://your-bucket.s3.amazonaws.com/countach/level2.jpg'),
    (3, 'Full Body',    'Complete exterior in full detail.', 24.99, 'https://your-bucket.s3.amazonaws.com/countach/level3.jpg'),
    (4, 'Cockpit',      'Raw interior experience.',          29.99, 'https://your-bucket.s3.amazonaws.com/countach/level4.jpg')
) AS l(lvl, name, desc, price, url);

-- Sample content: Premium tier
WITH c AS (
    INSERT INTO content_items (title, description, tier)
    VALUES ('Bugatti Chiron', 'The pinnacle of hypercars.', 'premium')
    RETURNING id
)
INSERT INTO content_levels (content_id, level_number, name, description, price, media_url)
SELECT c.id, l.lvl, l.name, l.desc, l.price, l.url
FROM c, (VALUES
    (1, 'Quad Exhaust',    'The signature Bugatti exhaust.',       29.99, 'https://your-bucket.s3.amazonaws.com/chiron/level1.jpg'),
    (2, 'Front & EB Logo', 'Iconic front grille and EB badge.',    39.99, 'https://your-bucket.s3.amazonaws.com/chiron/level2.jpg'),
    (3, '4K Walkaround',   'Full 4K exterior walkthrough.',        49.99, 'https://your-bucket.s3.amazonaws.com/chiron/level3.jpg'),
    (4, 'Video Cockpit',   'Full interior video tour.',            59.99, 'https://your-bucket.s3.amazonaws.com/chiron/level4.mp4')
) AS l(lvl, name, desc, price, url);

-- ============================================================
-- USEFUL QUERIES FOR OPERATIONS
-- ============================================================

-- Check who has access to what right now:
-- SELECT * FROM active_access_view;

-- Revenue summary:
-- SELECT * FROM revenue_summary;

-- Manually grant access (emergency/support use):
-- INSERT INTO user_access (user_id, content_id, level_id, expires_at)
-- VALUES ('<user-uuid>', '<content-uuid>', '<level-uuid>', NOW() + INTERVAL '12 hours');

-- Revoke access immediately:
-- UPDATE user_access SET is_active = FALSE
-- WHERE user_id = '<user-uuid>' AND level_id = '<level-uuid>';

-- Run access expiry manually:
-- SELECT expire_old_access();