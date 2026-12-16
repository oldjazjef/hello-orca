/** A tree of messages: every leaf is a string, every inner node groups related messages. */
export interface MessageTree {
  readonly [key: string]: string | MessageTree;
}

/** The same shape as `T`, with every leaf widened to `string`: the type a translation has to fill. */
export type Translation<T> = { readonly [K in keyof T]: T[K] extends string ? string : Translation<T[K]> };

/** All dot paths to leaves of `T`, e.g. `"shell.userMenu.signOut"`. */
export type LeafPaths<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : LeafPaths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

/** The value of `T` at the dot path `P`. */
export type AtPath<T, P extends string> = P extends `${infer Head}.${infer Rest}`
  ? Head extends keyof T
    ? AtPath<T[Head], Rest>
    : never
  : P extends keyof T
    ? T[P]
    : never;

/** The placeholder names in a message, e.g. `"Hello {name}"` gives `"name"`. */
export type Placeholders<S> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | Placeholders<Rest> : never;

export type ParamValue = string | number;
