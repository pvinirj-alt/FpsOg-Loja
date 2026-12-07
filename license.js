'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const { PLAN_IDS } = require('./plans');

function checkIssued(data, plan) {
  if (!data || typeof data.key !== 'string' || !Number.isInteger(data.id) || data.plan !== plan) {
    throw new Error('Resposta inesperada do gerador de keys');
  }
  return { id: data.id, plan: data.plan, key: data.key };
}

function checkPlan(plan) {
  if (!PLAN_IDS.includes(plan)) throw new Error(`Plano inválido: ${plan}`);
}

/**
 * Modo API (recomendado quando o gerador está hospedado, ex.: Railway).
 * O bot chama, por HTTPS, as rotas de administração do server.py:
 *   POST /admin/issue   corpo: o plano (ex. "7d")   -> JSON {id, plan, key}
 *   POST /admin/revoke  corpo: o ID da licença       -> "revoked" | 404
 * Autenticação: cabeçalho "Authorization: Bearer <LICENSE_API_TOKEN>".
 */
function validateActivePage(data,page) {
  if(!data || !Number.isSafeInteger(data.total) || data.total<0 || data.page!==page || data.pageSize!==10 || !Array.isArray(data.licenses) || data.licenses.length>10) throw Error('Resposta inválida da consulta de licenças');
  return {...data,licenses:data.licenses.map(x=>{
    if(!Number.isSafeInteger(x.id)||x.id<1||!PLAN_IDS.includes(x.plan)||!Number.isSafeInteger(x.activated)||x.activated<0||!(x.expires===null||Number.isSafeInteger(x.expires))) throw Error('Dados inválidos da licença');
    return {id:x.id,plan:x.plan,activated:x.activated,expires:x.expires};
  })};
}
function validateStatusRow(x) {
  const timestamp=v=>Number.isSafeInteger(v)&&v>=0;
  if(!x||!Number.isSafeInteger(x.id)||x.id<1||!PLAN_IDS.includes(x.plan)||!timestamp(x.created)||
      !(x.activated===null||timestamp(x.activated))||!(x.expires===null||timestamp(x.expires))||![0,1].includes(x.revoked)) throw Error('Dados inválidos da licença');
  return {id:x.id,plan:x.plan,created:x.created,activated:x.activated,expires:x.expires,revoked:x.revoked};
}
function validateInventory(d,page) {
  if(!d||d.page!==page||d.pageSize!==10||![d.now,d.total,d.active,d.pending].every(v=>Number.isSafeInteger(v)&&v>=0)||
     d.active+d.pending!==d.total||!Array.isArray(d.licenses)||d.licenses.length>10) throw Error('Resposta inválida da consulta');
  return {...d,licenses:d.licenses.map(validateStatusRow)};
}
function validateStatus(d,id) {
  if(!d||!Number.isSafeInteger(d.now)||d.now<0||!(d.license===null||d.license?.id===id)) throw Error('Resposta inválida da consulta');
  return {now:d.now,license:d.license===null?null:validateStatusRow(d.license)};
}
function checkId(id) { if(!Number.isSafeInteger(id)||id<1) throw Error('ID inválido'); }
function checkPage(page) {
  if(!Number.isInteger(page)||page<1||page>1000000) throw Error('Página inválida');
}
function createApiLicense({ apiUrl, apiToken }) {
  const base = apiUrl.replace(/\/+$/, '');

  async function post(route, body) {
    const response = await fetch(base + route, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'text/plain' },
      body,
      redirect: 'error', // nunca seguir redirecionamento com o token no cabeçalho
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, text: await response.text() };
  }

  return {
    async listInventory(page=1) {
      checkPage(page);
      const {status,text}=await post('/admin/inventory',String(page));
      if(status!==200) throw Error('Consulta de licenças respondeu HTTP '+status);
      return validateInventory(JSON.parse(text),page);
    },
    async getStatus(id) {
      checkId(id);
      const {status,text}=await post('/admin/status',String(id));
      if(status!==200) throw Error('Consulta de licença respondeu HTTP '+status);
      return validateStatus(JSON.parse(text),id);
    },
    async listActive(page=1) {
      checkPage(page);
      const {status,text}=await post('/admin/active',String(page));
      if(status!==200) throw Error('Consulta de licenças respondeu HTTP '+status);
      return validateActivePage(JSON.parse(text),page);
    },
    async issueKey(plan) {
      checkPlan(plan);
      const { status, text } = await post('/admin/issue', plan);
      if (status !== 200) throw new Error(`Gerador respondeu HTTP ${status}`);
      return checkIssued(JSON.parse(text), plan);
    },

    async revokeLicense(id) {
      if (!Number.isInteger(id) || id <= 0) throw new Error('ID inválido');
      const { status } = await post('/admin/revoke', String(id));
      if (status === 200) return true;
      if (status === 404) return false;
      throw new Error(`Gerador respondeu HTTP ${status}`);
    },
  };
}

/**
 * Modo local: roda `python server.py --db <banco> issue <plano>` na mesma máquina.
 */
function createCliLicense({ python, script, db }) {
  const [command, ...prefixArgs] = python.trim().split(/\s+/);

  function run(args) {
    return new Promise((resolve, reject) => {
      execFile(
        command,
        [...prefixArgs, script, '--db', db, ...args],
        { cwd: path.dirname(script), timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) {
            error.stderr = String(stderr || '');
            return reject(error);
          }
          resolve(String(stdout));
        },
      );
    });
  }

  return {
    async listInventory(page=1) {
      checkPage(page);
      const rows=JSON.parse(await run(['list']));
      const now=Math.floor(Date.now()/1000);
      const valid=rows.filter(x=>x.revoked===0&&(x.activated===null||x.activated<=now)&&(x.expires===null||x.expires>now))
        .sort((a,b)=>Number(a.activated===null)-Number(b.activated===null)||(a.expires??Infinity)-(b.expires??Infinity)||a.id-b.id);
      const active=valid.filter(x=>x.activated!==null).length;
      return validateInventory({now,total:valid.length,active,pending:valid.length-active,page,pageSize:10,licenses:valid.slice((page-1)*10,page*10)},page);
    },
    async getStatus(id) {
      checkId(id);
      const rows=JSON.parse(await run(['list']));
      return validateStatus({now:Math.floor(Date.now()/1000),license:rows.find(x=>x.id===id)||null},id);
    },
    async listActive(page=1) {
      checkPage(page);
      const rows=JSON.parse(await run(['list']));
      const now=Math.floor(Date.now()/1000);
      const active=rows.filter(x=>x.revoked===0 && Number.isInteger(x.activated) && x.activated<=now && (x.expires===null||x.expires>now))
        .sort((a,b)=>(a.expires??Infinity)-(b.expires??Infinity)||a.id-b.id);
      return validateActivePage({total:active.length,page,pageSize:10,licenses:active.slice((page-1)*10,page*10)},page);
    },
    async issueKey(plan) {
      checkPlan(plan);
      const out = await run(['issue', plan]);
      return checkIssued(JSON.parse(out.trim().split('\n').pop()), plan);
    },

    async revokeLicense(id) {
      if (!Number.isInteger(id) || id <= 0) throw new Error('ID inválido');
      try {
        await run(['revoke', String(id)]);
        return true;
      } catch (err) {
        if (/license ID not found/i.test(err.stderr || '')) return false;
        throw err;
      }
    },
  };
}

/** Se LICENSE_API_URL estiver definida usa a API; senão usa o server.py local. */
function createLicense(options) {
  return options.apiUrl ? createApiLicense(options) : createCliLicense(options);
}

module.exports = { createLicense, createApiLicense, createCliLicense };
