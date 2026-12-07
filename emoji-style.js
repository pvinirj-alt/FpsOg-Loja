'use strict';
// Resolve only the configured guild's emojis; do not depend on environment IDs.
const fallback=Object.freeze({cart:'🛒',shop:'🛍️',key:'🔑',wallet:'💳',pix:'▦',coupon:'🏷️',success:'✓',cancel:'✕',pending:'🕒',refresh:'🔄',secure:'🛡️',ticket:'🎫',support:'🎧',product:'📦',warning:'⚠️',settings:'⚙️',success_green:'✅',warning_yellow:'⚠️',cancel_red:'❌'});
// Discord component fallback must be a valid Unicode emoji (not arbitrary text).
const componentFallback=Object.freeze({...fallback,pix:'💠',success:'✅',cancel:'❌'});
function createEmojiStyle(client,guildId) {
  function find(name) {
    return client.guilds.cache.get(guildId)?.emojis.cache.find(e=>e.name===name && e.available!==false && (!e.roles?.cache?.size || e.roles.cache.some(r=>e.guild?.members?.me?.roles.cache.has(r.id))));
  }
  function text(name,label,plain=false) {
    const e=plain?null:find(name);
    const icon=e?'<'+(e.animated?'a':'')+':'+e.name+':'+e.id+'>':fallback[name];
    return icon?icon+' '+label:label;
  }
  function button(builder,name,plain=false) {
    const e=plain?null:find(name);
    if(e) builder.setEmoji({id:e.id,name:e.name,animated:Boolean(e.animated)});
    else if(componentFallback[name]) builder.setEmoji(componentFallback[name]);
    return builder;
  }
  async function load() {
    const guild=await client.guilds.fetch(guildId);
    await guild.emojis.fetch();
    return Object.keys(fallback).filter(name=>Boolean(find(name))).length;
  }
  return {text,button,load};
}
module.exports={createEmojiStyle};
