#!/usr/bin/env python3
"""Code-only release of the verified App Review backend corrections. Existing controller owns rollback."""
import html
import importlib.util
import json
import os
import urllib.request
import urllib.error
OLD = "1f5a5e58b8c48ae8d804f910834758bdc9246f64"
NEW = "f22bc2a058f2ce30089dd010f0e16a4a22a1c3e7"
spec = importlib.util.spec_from_file_location("paid", "/tmp/ar-build60-controlled-deploy.py")
paid = importlib.util.module_from_spec(spec)
spec.loader.exec_module(paid)

def read(path):
    try:
        with urllib.request.urlopen(urllib.request.Request(paid.URL+path,
                headers={"Accept":"application/json"}), timeout=30) as response:
            return json.load(response)
    except Exception:
        raise paid.Stop("Existing public API unavailable; no unverified promotion.") from None

def verify_privacy():
    paths = {
        "en":"Account > Account Preferences > Delete Account",
        "es":"Cuenta > Preferencias de la Cuenta > Eliminar cuenta",
        "fr":"Compte > Préférences du Compte > Supprimer le compte",
        "it":"Account > Preferenze dell’Account > Elimina account",
        "de":"Konto > Kontoeinstellungen > Konto löschen",
    }
    def fetch(route):
        try:
            with urllib.request.urlopen(urllib.request.Request(paid.URL+route,
                    headers={"Accept":"text/html","Cache-Control":"no-cache"}),timeout=30) as response:
                if response.status != 200 or response.geturl() != paid.URL+route:
                    raise ValueError("Wrong response")
                return html.unescape(response.read(350_000).decode("utf8"))
        except Exception:
            raise paid.Stop("Public privacy route unavailable; no unverified promotion.") from None
    for lang, marker in paths.items():
        route = "/privacy?lang="+lang
        body = fetch(route)
        if not all(x in body for x in ("Google Cloud Run","Render",marker)):
            raise paid.Stop("Public privacy disclosure mismatch in "+lang+".")
        if lang == "en" and "December 18, 2026" not in body:
            raise paid.Stop("Public privacy revision date mismatch.")
    if "Open Account, then Account Preferences" not in fetch("/account-deletion"):
        raise paid.Stop("Public account deletion navigation mismatch.")
    print("PASS live privacy and deletion navigation in all five languages.")

def verify_message_auth():
    request = urllib.request.Request(paid.URL+"/travel/message/report",
        data=b"{}", headers={"Content-Type":"application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=30):
            raise paid.Stop("Unauthenticated message report unexpectedly accepted.")
    except urllib.error.HTTPError as error:
        if error.code not in (401,403):
            raise paid.Stop("Message report route did not enforce authentication.") from None
    except paid.Stop:
        raise
    except Exception:
        raise paid.Stop("Message report authentication probe unavailable.") from None
    print("PASS unauthenticated report route denied.")

def revision(name):
    return paid.meta("run","revisions","describe",name,
        f"--project={paid.PROJECT}",f"--region={paid.REGION}")

def settings(rev):
    s=rev.get("spec",{})
    c=s.get("containers",[{}])[0]
    env={e["name"]:e for e in c.get("env",[]) if e["name"]!="AR_RELEASE_COMMIT"}
    ann=rev.get("metadata",{}).get("annotations",{})
    return (env,s.get("serviceAccountName"),s.get("containerConcurrency"),
        s.get("timeoutSeconds"),c.get("resources"),c.get("ports"),
        ann.get("autoscaling.knative.dev/minScale","0"),
        ann.get("autoscaling.knative.dev/maxScale","100"))

def cap(service):
    return (service.get("scaling",{}).get("maxInstanceCount") or
            service.get("metadata",{}).get("annotations",{}).get("run.googleapis.com/maxScale"))

def main():
    if os.environ.get("GITHUB_SHA")!=NEW or os.environ.get("GITHUB_REF")!="refs/heads/release/current":
        raise paid.Stop("Only the approved isolated source on the protected release workflow is permitted.")
    if os.environ.get("FOUNDER_CONFIRM")!="DEPLOY_EXISTING_PAID_CODE_ONLY":
        raise paid.Stop("Code-only approval required.")
    if any(os.environ.get(k) for k in ("ENABLE_MANUAL_CAPTURE","FOUNDER_FIREBASE_UID","RECRUITER_FOUNDER_USERNAME")) or os.environ.get("FOUNDER_GOOGLE_OPS_CONFIRM","NO")!="NO":
        raise paid.Stop("No feature or identity mutation permitted.")
    health=read("/health")
    config=read("/config")
    if health.get("commit")==NEW[:7] and health.get("operationalReady") is True and config.get("canTakePayment") is True:
        paid.public_readiness(NEW,require_manual_capture=True)
        verify_privacy()
        verify_message_auth()
        print("Already serving approved backend; no repeated deployment.")
        return
    if health.get("commit")!=OLD[:7] or config.get("manualTravelAuthorization") is not True:
        raise paid.Stop("Actual serving source or capture mode differs from certified baseline.")
    service=paid.meta("run","services","describe",paid.SERVICE,
        f"--project={paid.PROJECT}",f"--region={paid.REGION}")
    old=paid.require_single_traffic(service)
    old_settings=settings(revision(old))
    old_cap=cap(service)
    if str(old_cap)!="20":
        raise paid.Stop("Service capacity differs from certified existing configuration.")
    original_wait=paid.wait_for_created_ready_revision
    def verify_candidate(previous,*args,**kwargs):
        name,after=original_wait(previous,*args,**kwargs)
        if previous!=old or settings(revision(name))!=old_settings or cap(after)!=old_cap:
            raise paid.Stop("Runtime settings, bindings or capacity differ; old traffic untouched.")
        print("PASS exact existing environment, runtime identity, concurrency and capacity preserved.")
        return name,after
    paid.wait_for_created_ready_revision=verify_candidate
    original_health=paid.public_readiness
    def verify_public(sha=None,require_manual_capture=False):
        original_health(sha,require_manual_capture=True)
        if sha == NEW:
            verify_privacy()
            verify_message_auth()
    paid.public_readiness=verify_public
    paid.main()

if __name__=="__main__":
    try:main()
    except paid.Stop as error:
        print("STOP:",str(error))
        raise SystemExit(1)
