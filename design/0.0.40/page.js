// Standalone visual sketches. The forms never submit to a server.
const get = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
function notice(title,text) {
  get('modal-title').textContent=title;
  get('modal-text').textContent=text;
  get('modal').showModal();
}
const search = document.querySelector('.search');
if (search) {
  const sidebar=document.querySelector('.sidebar');
  get('filters').onclick=()=>{
    const expanded=sidebar.classList.toggle('open');
    get('filters').setAttribute('aria-expanded',String(expanded));
  };
  const cards=all('.site');
  function filter() {
    const data=new FormData(sidebar);
    const matches=(field,value)=>!data.has(field)||data.getAll(field).includes(value);
    const query=search.querySelector('input').value.trim().toLowerCase();
    const order=get('sort').selectedIndex;
    const visible=cards.filter(card=>{
      const {price,size,type,kind}=card.dataset;
      const group=size<50000?'До 50 тыс.':size>100000?'Более 100 тыс.':'50–100 тыс.';
      const marked=card.querySelector('.bookmark').getAttribute('aria-pressed')==='true';
      return matches('size',group) && matches('type',type) && matches('kind',kind)
        && card.innerText.toLowerCase().includes(query) && (order!==3 || marked)
        && (!data.get('from') || +price>=+data.get('from')) && (!data.get('to') || +price<=+data.get('to'));
    });
    if (order===1) visible.sort((a,b)=>a.dataset.price-b.dataset.price);
    if (order===2) visible.sort((a,b)=>b.dataset.size-a.dataset.size);
    get('found').textContent=visible.length;
    get('noresult').hidden=visible.length>0;
    document.querySelector('.cards').replaceChildren(...visible);
  }
  search.onsubmit=e=>{e.preventDefault();filter();};
  search.oninput=sidebar.oninput=get('sort').onchange=filter;
  sidebar.onsubmit=e=>e.preventDefault();
  sidebar.onreset=()=>{search.reset(); get('sort').selectedIndex=0; queueMicrotask(filter);};
  all('.choose, .bookmark').forEach(button=>{
    const original=button.innerHTML;
    button.onclick=()=>{
      const pressed=button.getAttribute('aria-pressed')!=='true';
      button.setAttribute('aria-pressed',String(pressed));
      if (button.classList.contains('choose')) button.innerHTML=pressed?'✓ В подборке':original;
      if (get('sort').selectedIndex===3) filter();
    };
  });
}
all('[data-filter]').forEach(tab=>tab.onclick=()=>{
  all('[data-filter]').forEach(other=>other.setAttribute('aria-pressed',String(tab===other)));
  all('[data-role]').forEach(task=>task.hidden=tab.dataset.filter!=='all' && tab.dataset.filter!==task.dataset.role);
  all('.group').forEach(group=>group.hidden=!group.querySelector('.task:not([hidden])'));
});
if (get('state')) get('state').onchange=()=>{
  all('[data-state]').forEach(item=>item.hidden=get('state').selectedIndex>0 && item.dataset.state!==get('state').value);
};
if (get('answer')) {
  get('answer').onclick=()=>{
    get('reply').hidden=false;
    get('answer').hidden=true;
    get('reply').querySelector('textarea').focus();
  };
  if (location.hash==='#issue') get('answer').click();
  get('reply').onsubmit=e=>{
    e.preventDefault();
    notice('Ответ подготовлен','В эскизе сообщение остаётся на этой странице.');
  };
  get('report').onsubmit=e=>{
    e.preventDefault();
    const {views,clicks,actions}=e.target.elements;
    if (+clicks.value>+views.value || +actions.value>+clicks.value) {
      return notice('Проверьте показатели','Число кликов не может превышать число показов, а конверсий — число кликов.');
    }
    notice('Отчёт подготовлен','Это эскиз страницы. Данные не отправлены рекламодателю.');
  };
}
