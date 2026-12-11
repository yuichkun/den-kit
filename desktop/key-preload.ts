import { ipcRenderer } from 'electron';
window.addEventListener('DOMContentLoaded', () => {
  const input = document.querySelector('input')!;
  document.querySelector('form')!.addEventListener('submit', event => {
    event.preventDefault();
    ipcRenderer.send('den-kit:key-submit', input.value);
    input.value = '';
  });
  document
    .getElementById('cancel')!
    .addEventListener('click', () => ipcRenderer.send('den-kit:key-submit', null));
});
