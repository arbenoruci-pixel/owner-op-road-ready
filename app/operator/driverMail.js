// Keep the app and its saved stop available when the driver returns from Mail.
export function openDriverMail(href) {
  if (!href?.startsWith('mailto:')) return;
  const link = document.createElement('a');
  link.href = href;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } catch {
    // Embedded browsers may block an external mail handler. The addressed
    // draft stays open so the driver can use its explicit Open in Mail link.
  } finally {
    link.remove();
  }
}
