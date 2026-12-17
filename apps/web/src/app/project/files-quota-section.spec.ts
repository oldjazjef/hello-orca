import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import type { FilesQuota } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { FilesQuotaSection, quotaBytesOf, quotaInputOf } from "./files-quota-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/files/quota`;
const GB = 1024 ** 3;

function quota(quotaBytes: number, isCustom: boolean): FilesQuota {
  return { quotaBytes, isCustom, defaultQuotaBytes: 2 * GB, usedBytes: 1024 ** 2 };
}

describe("FilesQuotaSection", () => {
  it("converts between bytes and the input", () => {
    expect(quotaInputOf(2 * GB)).toEqual({ value: 2, unit: "GB" });
    expect(quotaInputOf(1536 * 1024 ** 2)).toEqual({ value: 1536, unit: "MB" });
    expect(quotaBytesOf(5, "GB")).toBe(5 * GB);
    expect(quotaBytesOf(0, "MB")).toBeUndefined();
    expect(quotaBytesOf(1.5, "MB")).toBeUndefined();
    expect(quotaBytesOf(Number.NaN, "MB")).toBeUndefined();
  });

  it("shows the limit, saves a new one and resets to the default", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(FilesQuotaSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.detectChanges();
    http.expectOne(URL).flush(quota(2 * GB, false));
    fixture.detectChanges();
    const element = hostElement(fixture);
    expect(element.querySelector("[data-testid=files-quota-usage]")?.textContent).toContain("1.0 MB of 2.0 GB used");
    expect(element.querySelector("[data-testid=files-quota-reset]")).toBeNull();

    const input = element.querySelector<HTMLInputElement>("[data-testid=files-quota-input]");
    if (input === null) {
      throw new Error("Input is missing");
    }
    input.value = "5";
    element.querySelector<HTMLFormElement>("[data-testid=files-quota-form]")?.dispatchEvent(new Event("submit"));
    const save = http.expectOne(URL);
    expect(save.request.method).toBe("PUT");
    expect(save.request.body).toEqual({ quotaBytes: 5 * GB });
    save.flush(quota(5 * GB, true));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=files-quota-saved]")).not.toBeNull();

    element.querySelector<HTMLButtonElement>("[data-testid=files-quota-reset]")?.click();
    const reset = http.expectOne(URL);
    expect(reset.request.body).toEqual({ quotaBytes: null });
    reset.flush(quota(2 * GB, false));
    http.verify();
  });
});
