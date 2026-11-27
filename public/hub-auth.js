const login = document.querySelector('#hub-login');
const STORAGE_KEY = 'lead_hub_admin_token';
let adminToken = '';
try { adminToken = sessionStorage.getItem(STORAGE_KEY) || ''; } catch {}

export async function hubFetch(path, options = {}) {
 const headers = new Headers(options.headers);
 if (adminToken) headers.set('Authorization', 'Bearer ' + adminToken);
 const response = await fetch(path, {...options, headers, redirect: 'error'});
 if (response.status === 403) {
  adminToken = '';
  try { sessionStorage.removeItem(STORAGE_KEY); } catch {}
  if (login) login.hidden = false;
 }
 return response;
}

export function bindHubLogin(reload) {
 if (!login) return;
 login.addEventListener('submit', event => {
  event.preventDefault();
  const input = login.elements.token;
  adminToken = input.value.trim();
  try {
   if (adminToken) sessionStorage.setItem(STORAGE_KEY, adminToken);
   else sessionStorage.removeItem(STORAGE_KEY);
  } catch {}
  input.value = '';
  login.hidden = true;
  reload();
 });
}
