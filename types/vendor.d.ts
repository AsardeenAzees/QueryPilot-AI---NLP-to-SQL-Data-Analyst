declare module "tailwind-merge" {
  type ClassNameValue = string | undefined | null | false;
  export function twMerge(...classLists: ClassNameValue[]): string;
}
