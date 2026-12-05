// Token do usuário logado (Supabase) para chamar /api/claude. Funciona em qualquer página do site.
(function(){
  function token(){ try{ for(let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if(/^sb-.*-auth-token$/.test(k)){ const v=JSON.parse(localStorage.getItem(k)); const t=v&&(v.access_token||(v.currentSession&&v.currentSession.access_token)); if(t) return t; } } }catch(e){} return ''; }
  window.fazaiAuthHeaders=function(h){ const t=token(); return Object.assign({'Content-Type':'application/json'},h||{},t?{Authorization:'Bearer '+t}:{}); };
})();
