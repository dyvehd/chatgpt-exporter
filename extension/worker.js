chrome.action.onClicked.addListener(tab=>{
  if(tab.id==null)return;
  chrome.tabs.create({url:chrome.runtime.getURL('index.html')+'?tab='+tab.id});
});
