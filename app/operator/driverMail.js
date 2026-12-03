// Keep the app and its saved stop available when the driver returns from Mail.
export function openDriverMail(href) {
  if (!href?.startsWith('mailto:')) return;
  const link = document.createElement('a');
  link.href = href;
  link.hidden = true;
  document.body.append(link);
  try {link.click();} finally {link.remove();}
}
