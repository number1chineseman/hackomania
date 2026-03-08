CREATE DATABASE IF NOT EXISTS community_fund;
USE community_fund;

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  created_at DATETIME NOT NULL,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL,
  interledger_address VARCHAR(255) NOT NULL,
  household_size INT NOT NULL,
  dependents INT NOT NULL,
  address VARCHAR(255) NOT NULL,
  postal_code VARCHAR(64) NOT NULL,
  city VARCHAR(128) NOT NULL,
  state VARCHAR(128) NOT NULL,
  country VARCHAR(128) NOT NULL,
  INDEX idx_users_created_at (created_at),
  INDEX idx_users_ilp (interledger_address)
);
