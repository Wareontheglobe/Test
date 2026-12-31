// Makes the key pair that signs Blog Quest's notifications. The private half is shown once, to be copied
// into the private repo's secrets; the sender works out the public half from it. Nothing is stored or sent.
const $ = (id) => document.getElementById(id);
try {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  $("key").value = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;
} catch (e) { $("said").textContent = "This browser can't make a key. Try a current version of Chrome or Safari."; $("copy").disabled = true; }
$("copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("key").value); $("said").textContent = "Copied. Now paste it on GitHub's secret page."; }
  catch (e) { $("key").type = "text"; $("key").select(); $("said").textContent = "Select the key above and copy it."; }
});
