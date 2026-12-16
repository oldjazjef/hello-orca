import { provideHttpClient, withInterceptors } from "@angular/common/http";
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from "@angular/core";
import { provideRouter, TitleStrategy } from "@angular/router";
import { AttentionTitleStrategy } from "./attention/attention-title";
import { routes } from "./app.routes";
import { unauthorizedInterceptor } from "./auth/unauthorized.interceptor";

export const appConfig: ApplicationConfig = {
  providers: [provideBrowserGlobalErrorListeners(), provideHttpClient(withInterceptors([unauthorizedInterceptor])), provideRouter(routes), { provide: TitleStrategy, useExisting: AttentionTitleStrategy }],
};
