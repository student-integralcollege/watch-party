const incrementWindowScript = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

export async function incrementRateLimitCounter(redisClient, key, windowMs) {
  return Number(await redisClient.eval(incrementWindowScript, {
    keys: [key],
    arguments: [String(Math.ceil(windowMs / 1000))],
  }));
}
