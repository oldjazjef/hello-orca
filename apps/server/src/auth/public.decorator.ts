import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "orca:isPublic";

/** Nimmt einen Endpunkt (oder Controller) vom globalen `AuthGuard` aus. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
