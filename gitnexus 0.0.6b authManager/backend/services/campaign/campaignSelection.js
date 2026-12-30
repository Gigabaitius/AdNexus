const { database } = require('../../config/database');
const { NotFoundError } = require('../../utils/errors');
const { conflict, today } = require('./bookingScope');
const offer = require('../../models/platform/publicOffer');

const snapshot = `coalesce((SELECT jsonb_build_object('revision', cs.revision, 'items', cs.items)
  FROM campaign_selections cs WHERE cs.campaign_id=campaigns.id AND cs.owner_id=campaigns.user_id),
  '{"revision":0,"items":[]}'::jsonb)`;

// The catalog needs the destination and current choices, not a private brief,
// campaign budget, review notes, reporting data or dispute history.
function destinations(user) {
  return database.all(`SELECT id,title,${snapshot} AS selection,
    ARRAY(SELECT platform_id FROM placement_requests WHERE campaign_id=campaigns.id) AS requested
    FROM campaigns WHERE user_id=$1 AND planning_only AND deleted_at IS NULL
      AND status='draft' AND settled_at IS NULL AND end_date>=${today} ORDER BY id DESC`,[user]);
}

// Called after acquiring the campaign lock, also used by send().
async function read(id, user, revision) {
  const saved = await database.get(`SELECT revision, items FROM campaign_selections
    WHERE campaign_id=$1 AND owner_id=$2`,[id,user]) || { revision:0, items:[] };
  if (revision !== undefined && saved.revision !== revision) {
    throw conflict('Selection changed on another device. Refresh the campaign before continuing.');
  }
  return saved;
}

function write(id, user, saved, items) {
  return database.get(`INSERT INTO campaign_selections(campaign_id,owner_id,revision,items)
    VALUES ($1,$2,$3,$4) ON CONFLICT (campaign_id) DO UPDATE SET
    owner_id=excluded.owner_id, revision=excluded.revision, items=excluded.items
    RETURNING revision,items`,[id,user,saved.revision+1,JSON.stringify(items)]);
}

async function change(user, id, { revision, add, remove }) {
  return database.withTransaction(async () => {
    const draft = await database.get(`SELECT id FROM campaigns WHERE id=$1 AND user_id=$2
      AND planning_only AND deleted_at IS NULL AND settled_at IS NULL AND status='draft'
      AND end_date>=${today} FOR UPDATE`,[id,user]);
    if (!draft) throw new NotFoundError('Active campaign not found');
    const saved = await read(id,user,revision);
    const items = new Map(saved.items.map(item => [item.id,item]));
    if (remove) {
      // Deletion must still work after an offer disappears from the catalog.
      if (!items.delete(remove)) throw conflict('This platform is no longer selected.');
    } else {
      const ids = add.map(item => item.id);
      const rows = await database.all(`SELECT p.id,p.url,p.reputation_version AS platform_version,
        ${offer.formatList} AS formats, json_build_object('model',pp.pricing_model,'currency',pp.currency,
        'rate',${offer.rate},'minimum_budget',pp.minimum_budget,'metric',${offer.metric},
        'metricRate',${offer.metricRate},'period',${offer.period}) AS pricing
        ${offer.joins} WHERE ${offer.tradable} AND p.id=ANY($1::int[]) AND p.user_id<>$2
          AND NOT EXISTS (SELECT FROM placement_requests r WHERE r.campaign_id=$3 AND r.platform_id=p.id)
        ORDER BY p.id FOR SHARE OF p,pm,pp,af`,[ids,user,id]);
      if (rows.length!==ids.length) throw conflict('Platform unavailable or already requested. Refresh the catalog.');
      await offer.lockEligible(ids);
      for (const choice of add) {
        const row = rows.find(item => item.id===choice.id);
        if (row.platform_version!==choice.platform_version || !row.formats.includes(choice.format) || !(row.pricing.rate>0)) {
          throw conflict('Listing or format changed. Refresh the catalog.');
        }
        items.set(choice.id,{id:row.id,platform_version:row.platform_version,url:row.url,
          pricing:row.pricing,format:choice.format});
      }
      if (items.size>20) throw conflict('Choose up to 20 platforms per campaign.');
    }
    return write(id,user,saved,[...items.values()]);
  });
}

async function sent(id, user, saved, ids) {
  const retained = saved.items.filter(item => !ids.has(item.id));
  if (retained.length !== saved.items.length) await write(id,user,saved,retained);
}

module.exports = { snapshot, destinations, read, change, sent };
