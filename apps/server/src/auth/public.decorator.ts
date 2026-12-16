import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "orca:isPublic";

/** Exempts an endpoint (or controller) from the global `AuthGuard`. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
