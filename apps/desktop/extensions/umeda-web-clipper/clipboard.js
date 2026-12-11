chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message?.target !== 'clipboard' || typeof message.text !== 'string') return;
  const field = document.querySelector('textarea');
  field.value = message.text;
  field.select();
  try { respond(document.execCommand('copy')); }
  catch { respond(false); }
  finally { field.value = ''; }
});
