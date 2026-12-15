import { ROLES, USERS } from './policy.mjs';

export function blackouts(db,region) {
  return db.prepare('SELECT start,end FROM blackouts WHERE region=?').all(region)
    .map(({start,end})=>({start:new Date(start).toISOString(), end:new Date(end).toISOString()}));
}

export function roster(db) {
  const profiles = Object.values(USERS).filter(u => u.role === ROLES.AGENT);
  const saved = db.prepare('SELECT * FROM shifts WHERE user=?');
  const load = db.prepare("SELECT count(*) n FROM tickets WHERE owner=? AND status NOT IN ('CLOSED','RESOLVED')");
  return profiles.map(({user,region}) => {
    const config = saved.get(user) ?? {start:0,end:24,available:1,capacity:1000};
    return {user,region,blackoutEnd:blackouts(db,region)[0]?.end ?? null,...config,available:Boolean(config.available),load:load.get(user).n};
  });
}

export function saveShift(db, input, now) {
  const {user,start,end,available,capacity} = input;
  if (!Object.hasOwn(USERS,user) || USERS[user].role !== ROLES.AGENT ||
      ![start,end,capacity].every(Number.isInteger) || start<0 || start>=24 ||
      end<0 || end>24 || start===end || capacity<1 || capacity>100000 ||
      typeof available !== 'boolean') return false;
  if (input.holidayHours !== undefined) {
    const hours = input.holidayHours;
    if (!Number.isInteger(hours) || hours < 0 || hours > 168) return false;
    const region = USERS[user].region;
    if (hours === 0) db.prepare('DELETE FROM blackouts WHERE region=?').run(region);
    else db.prepare('INSERT OR REPLACE INTO blackouts(region,start,end) VALUES (?,?,?)')
      .run(region,now,now+hours*3600000);
  }
  db.prepare('INSERT OR REPLACE INTO shifts(user,start,end,available,capacity) VALUES(?,?,?,?,?)')
    .run(user,start,end,Number(available),capacity);
  return true;
}
