// Runs before each test file is imported: point Prisma at the test schema.
import { TEST_DATABASE_URL } from './test-db-url';

process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = 'test-secret';
process.env.NODE_ENV = 'test';
