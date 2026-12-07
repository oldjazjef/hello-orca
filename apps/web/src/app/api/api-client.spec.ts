import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { ZodError } from "zod";
import { ApiClient } from "./api-client";

describe("ApiClient", () => {
  let client: ApiClient;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    client = TestBed.inject(ApiClient);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  it("parst eine gültige Health-Antwort", () => {
    const results: unknown[] = [];
    client.getHealth().subscribe((health) => results.push(health));
    http.expectOne("/api/health").flush({
      status: "ok",
      info: { database: { status: "up" } },
      details: { database: { status: "up" } },
    });
    expect(results).toEqual([
      { status: "ok", info: { database: { status: "up" } }, details: { database: { status: "up" } } },
    ]);
  });

  it("meldet einen Fehler bei ungültiger Antwort", () => {
    const errors: unknown[] = [];
    client.getHealth().subscribe({ error: (error: unknown) => errors.push(error) });
    http.expectOne("/api/health").flush({ status: "kaputt" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ZodError);
  });

  it("reicht HTTP-Fehler weiter", () => {
    const errors: unknown[] = [];
    client.getHealth().subscribe({ error: (error: unknown) => errors.push(error) });
    http.expectOne("/api/health").flush({}, { status: 503, statusText: "Service Unavailable" });
    expect(errors).toHaveLength(1);
  });

  it("validiert den Server-Status und meldet 403 als HTTP-Fehler", () => {
    const errors: unknown[] = [];
    client.getServerStatus().subscribe({ error: (error: unknown) => errors.push(error) });
    http.expectOne("/api/admin/status").flush({ info: "kaputt" });
    expect(errors[0]).toBeInstanceOf(ZodError);

    client.getServerStatus().subscribe({ error: (error: unknown) => errors.push(error) });
    http.expectOne("/api/admin/status").flush({ message: "Nein" }, { status: 403, statusText: "Forbidden" });
    expect(errors).toHaveLength(2);
  });
});
