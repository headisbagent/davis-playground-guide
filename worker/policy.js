export const MAX_PENDING = 500;
export const HOURLY_LIMIT = 5;
// Each INSERT checks this expression inside its atomic SQLite statement.
// Profile suggestions and community reviews share the same bounded queue.
export const PENDING_COUNT_SQL = `(SELECT COUNT(*) FROM submissions WHERE status = 'pending')
  + (SELECT COUNT(*) FROM community_reviews WHERE status = 'pending')`;
