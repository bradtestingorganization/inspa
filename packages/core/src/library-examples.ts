/**
 * One small, ordinary use of each part of the well-known libraries. A dialog, a table or a set of tabs is nothing on its
 * own: these say what goes inside, so the Library can draw it and put all of it on a page.
 *
 * shadcn/ui's parts are files in the project, by file name; the other libraries' come from their package. `$button` on a
 * trigger makes it the project's own button, in the way the file's foundation (Radix or Base UI) asks for.
 */

export interface LibraryExample {
  /** What it is for, in a few words. */
  line: string;
  jsx: string;
  /** The props that pick a look, when the project's files don't say them. */
  kinds?: Record<string, string[]>;
  /** The size it has when none is said, when that is not the middle one. */
  size?: string;
  /** What can be switched on and off. */
  flags?: string[];
  /** Part of it opens over the page, and this prop draws it open. */
  opens?: string;
}

const OFF = ["disabled"];

/** By file name in the project's `ui` folder. */
export const SHADCN_EXAMPLES: Readonly<Record<string, LibraryExample>> = {
  accordion: {
    line: "Questions that open to show their answer",
    jsx: `<Accordion $one className="w-80">
  <AccordionItem value="shipping">
    <AccordionTrigger>When will it arrive?</AccordionTrigger>
    <AccordionContent>In three to five days.</AccordionContent>
  </AccordionItem>
  <AccordionItem value="returns">
    <AccordionTrigger>Can I return it?</AccordionTrigger>
    <AccordionContent>Yes, within 30 days.</AccordionContent>
  </AccordionItem>
</Accordion>`,
  },
  alert: {
    line: "A message that stays on the page",
    jsx: `<Alert className="w-80">
  <AlertTitle>Your trial ends on Friday</AlertTitle>
  <AlertDescription>Add a card to keep your projects.</AlertDescription>
</Alert>`,
  },
  "alert-dialog": {
    line: "Asks before something that can't be undone",
    opens: "defaultOpen",
    jsx: `<AlertDialog>
  <AlertDialogTrigger $button>Delete project</AlertDialogTrigger>
  <AlertDialogContent>
    <AlertDialogHeader>
      <AlertDialogTitle>Delete this project?</AlertDialogTitle>
      <AlertDialogDescription>You can't undo this.</AlertDialogDescription>
    </AlertDialogHeader>
    <AlertDialogFooter>
      <AlertDialogCancel>Cancel</AlertDialogCancel>
      <AlertDialogAction>Delete</AlertDialogAction>
    </AlertDialogFooter>
  </AlertDialogContent>
</AlertDialog>`,
  },
  "aspect-ratio": {
    line: "Keeps a picture's shape at any width",
    jsx: `<div className="w-64">
  <AspectRatio ratio={16 / 9} className="rounded-lg bg-muted" />
</div>`,
  },
  avatar: {
    line: "A person's picture or initials",
    jsx: `<Avatar>
  <AvatarFallback>AL</AvatarFallback>
</Avatar>`,
  },
  badge: { line: "A small label, such as a status", jsx: `<Badge>New</Badge>` },
  breadcrumb: {
    line: "Where this page is, with links back up",
    jsx: `<Breadcrumb>
  <BreadcrumbList>
    <BreadcrumbItem>
      <BreadcrumbLink href="#">Home</BreadcrumbLink>
    </BreadcrumbItem>
    <BreadcrumbSeparator />
    <BreadcrumbItem>
      <BreadcrumbPage>Settings</BreadcrumbPage>
    </BreadcrumbItem>
  </BreadcrumbList>
</Breadcrumb>`,
  },
  button: { line: "Does something when it is pressed", jsx: `<Button>Save changes</Button>`, flags: OFF },
  "button-group": {
    line: "Buttons that belong together",
    jsx: `<ButtonGroup>
  <Button variant="outline">Day</Button>
  <Button variant="outline">Week</Button>
  <Button variant="outline">Month</Button>
</ButtonGroup>`,
  },
  calendar: { line: "Picks a day", jsx: `<Calendar mode="single" className="rounded-lg border" />` },
  card: {
    line: "Holds one thing and what goes with it",
    jsx: `<Card className="w-80">
  <CardHeader>
    <CardTitle>Monthly report</CardTitle>
    <CardDescription>Ready to send to your team.</CardDescription>
  </CardHeader>
  <CardContent>Sales went up 12% since October.</CardContent>
  <CardFooter>
    <Button>Send report</Button>
  </CardFooter>
</Card>`,
  },
  carousel: {
    line: "Slides to go through one at a time",
    jsx: `<div className="px-12">
  <Carousel className="w-48">
    <CarouselContent>
      <CarouselItem>
        <div className="flex h-28 items-center justify-center rounded-lg bg-muted">First</div>
      </CarouselItem>
      <CarouselItem>
        <div className="flex h-28 items-center justify-center rounded-lg bg-muted">Second</div>
      </CarouselItem>
    </CarouselContent>
    <CarouselPrevious />
    <CarouselNext />
  </Carousel>
</div>`,
  },
  checkbox: {
    line: "Turns one choice on or off",
    jsx: `<Checkbox defaultChecked aria-label="Send me updates" />`,
    flags: OFF,
  },
  collapsible: {
    line: "Hides more until it is asked for",
    jsx: `<Collapsible className="w-64">
  <CollapsibleTrigger $button>Show details</CollapsibleTrigger>
  <CollapsibleContent className="pt-2">Ordered on 12 March, paid by card.</CollapsibleContent>
</Collapsible>`,
  },
  combobox: {
    line: "A choice you can type to find",
    opens: "defaultOpen",
    jsx: `<Combobox items={["Apple", "Banana", "Cherry"]}>
  <ComboboxInput placeholder="Pick a fruit" />
  <ComboboxContent>
    <ComboboxEmpty>Nothing found.</ComboboxEmpty>
    <ComboboxList>
      {(item: string) => (
        <ComboboxItem key={item} value={item}>
          {item}
        </ComboboxItem>
      )}
    </ComboboxList>
  </ComboboxContent>
</Combobox>`,
  },
  command: {
    line: "Type to find something to do",
    jsx: `<Command className="w-72 rounded-lg border">
  <CommandInput placeholder="Search" />
  <CommandList>
    <CommandEmpty>Nothing found.</CommandEmpty>
    <CommandGroup heading="Go to">
      <CommandItem>Dashboard</CommandItem>
      <CommandItem>Invoices</CommandItem>
      <CommandItem>Settings</CommandItem>
    </CommandGroup>
  </CommandList>
</Command>`,
  },
  "context-menu": {
    line: "The menu of a right click",
    jsx: `<ContextMenu>
  <ContextMenuTrigger className="flex h-24 w-64 items-center justify-center rounded-lg border border-dashed">Right click here</ContextMenuTrigger>
  <ContextMenuContent>
    <ContextMenuItem>Rename</ContextMenuItem>
    <ContextMenuItem>Duplicate</ContextMenuItem>
    <ContextMenuItem>Delete</ContextMenuItem>
  </ContextMenuContent>
</ContextMenu>`,
  },
  dialog: {
    line: "A window over the page",
    opens: "defaultOpen",
    jsx: `<Dialog>
  <DialogTrigger $button>Edit profile</DialogTrigger>
  <DialogContent>
    <DialogHeader>
      <DialogTitle>Edit profile</DialogTitle>
      <DialogDescription>Your team sees this name.</DialogDescription>
    </DialogHeader>
    <Input defaultValue="Ada Lovelace" aria-label="Name" />
    <DialogFooter>
      <Button>Save</Button>
    </DialogFooter>
  </DialogContent>
</Dialog>`,
  },
  drawer: {
    line: "Slides up from the bottom, good on phones",
    opens: "defaultOpen",
    jsx: `<Drawer>
  <DrawerTrigger $button>Show filters</DrawerTrigger>
  <DrawerContent>
    <DrawerHeader>
      <DrawerTitle>Filters</DrawerTitle>
      <DrawerDescription>Pick what the list shows.</DrawerDescription>
    </DrawerHeader>
    <DrawerFooter>
      <Button>Apply</Button>
    </DrawerFooter>
  </DrawerContent>
</Drawer>`,
  },
  "dropdown-menu": {
    line: "More to do, behind one button",
    opens: "defaultOpen",
    jsx: `<DropdownMenu>
  <DropdownMenuTrigger $button>More</DropdownMenuTrigger>
  <DropdownMenuContent>
    <DropdownMenuItem>Rename</DropdownMenuItem>
    <DropdownMenuItem>Duplicate</DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem>Delete</DropdownMenuItem>
  </DropdownMenuContent>
</DropdownMenu>`,
  },
  empty: {
    line: "What to show when there is nothing yet",
    jsx: `<Empty className="w-80">
  <EmptyHeader>
    <EmptyTitle>No projects yet</EmptyTitle>
    <EmptyDescription>Make your first one to get started.</EmptyDescription>
  </EmptyHeader>
  <EmptyContent>
    <Button>New project</Button>
  </EmptyContent>
</Empty>`,
  },
  field: {
    line: "An input with its label and help",
    jsx: `<Field className="w-72">
  <FieldLabel htmlFor="email">Email</FieldLabel>
  <Input id="email" type="email" placeholder="you@example.com" />
  <FieldDescription>We only write when something changes.</FieldDescription>
</Field>`,
  },
  "hover-card": {
    line: "A closer look while pointing at something",
    opens: "defaultOpen",
    jsx: `<HoverCard>
  <HoverCardTrigger className="underline">@ada</HoverCardTrigger>
  <HoverCardContent>Ada Lovelace, joined in March.</HoverCardContent>
</HoverCard>`,
  },
  input: { line: "One line of text to fill in", jsx: `<Input placeholder="you@example.com" aria-label="Email" className="w-64" />`, flags: OFF },
  "input-group": {
    line: "An input with something beside it",
    jsx: `<InputGroup className="w-64">
  <InputGroupInput placeholder="example" aria-label="Website" />
  <InputGroupAddon align="inline-end">.com</InputGroupAddon>
</InputGroup>`,
  },
  "input-otp": {
    line: "A code, one digit in each box",
    jsx: `<InputOTP maxLength={4} defaultValue="42">
  <InputOTPGroup>
    <InputOTPSlot index={0} />
    <InputOTPSlot index={1} />
    <InputOTPSlot index={2} />
    <InputOTPSlot index={3} />
  </InputOTPGroup>
</InputOTP>`,
    flags: OFF,
  },
  item: {
    line: "One row of a list",
    jsx: `<Item variant="outline" className="w-80">
  <ItemContent>
    <ItemTitle>Weekly summary</ItemTitle>
    <ItemDescription>Sent every Monday at 9.</ItemDescription>
  </ItemContent>
  <ItemActions>
    <Button variant="outline" size="sm">Edit</Button>
  </ItemActions>
</Item>`,
  },
  kbd: {
    line: "A key to press",
    jsx: `<KbdGroup>
  <Kbd>Ctrl</Kbd>
  <Kbd>K</Kbd>
</KbdGroup>`,
  },
  label: { line: "Names what is beside it", jsx: `<Label>Email</Label>` },
  menubar: {
    line: "Menus along the top, as in a desktop app",
    jsx: `<Menubar>
  <MenubarMenu>
    <MenubarTrigger>File</MenubarTrigger>
    <MenubarContent>
      <MenubarItem>New</MenubarItem>
      <MenubarItem>Open</MenubarItem>
    </MenubarContent>
  </MenubarMenu>
  <MenubarMenu>
    <MenubarTrigger>Edit</MenubarTrigger>
    <MenubarContent>
      <MenubarItem>Undo</MenubarItem>
    </MenubarContent>
  </MenubarMenu>
</Menubar>`,
  },
  "native-select": {
    line: "The browser's own list of choices",
    jsx: `<NativeSelect aria-label="Size">
  <NativeSelectOption value="s">Small</NativeSelectOption>
  <NativeSelectOption value="m">Medium</NativeSelectOption>
  <NativeSelectOption value="l">Large</NativeSelectOption>
</NativeSelect>`,
    flags: OFF,
  },
  "navigation-menu": {
    line: "A site's main links",
    jsx: `<NavigationMenu>
  <NavigationMenuList>
    <NavigationMenuItem>
      <NavigationMenuLink href="#">Product</NavigationMenuLink>
    </NavigationMenuItem>
    <NavigationMenuItem>
      <NavigationMenuLink href="#">Pricing</NavigationMenuLink>
    </NavigationMenuItem>
  </NavigationMenuList>
</NavigationMenu>`,
  },
  pagination: {
    line: "Goes through pages of results",
    jsx: `<Pagination>
  <PaginationContent>
    <PaginationItem>
      <PaginationPrevious href="#" />
    </PaginationItem>
    <PaginationItem>
      <PaginationLink href="#" isActive>
        1
      </PaginationLink>
    </PaginationItem>
    <PaginationItem>
      <PaginationLink href="#">2</PaginationLink>
    </PaginationItem>
    <PaginationItem>
      <PaginationNext href="#" />
    </PaginationItem>
  </PaginationContent>
</Pagination>`,
  },
  popover: {
    line: "A little more, beside what was pressed",
    opens: "defaultOpen",
    jsx: `<Popover>
  <PopoverTrigger $button>Share</PopoverTrigger>
  <PopoverContent>Anyone with the link can view this.</PopoverContent>
</Popover>`,
  },
  progress: { line: "How far along something is", jsx: `<Progress value={60} className="w-64" />` },
  "radio-group": {
    line: "One choice out of a few",
    jsx: `<RadioGroup defaultValue="month">
  <div className="flex items-center gap-2">
    <RadioGroupItem value="month" id="month" />
    <Label htmlFor="month">Monthly</Label>
  </div>
  <div className="flex items-center gap-2">
    <RadioGroupItem value="year" id="year" />
    <Label htmlFor="year">Yearly</Label>
  </div>
</RadioGroup>`,
    flags: OFF,
  },
  attachment: {
    line: "A file that goes with something",
    jsx: `<Attachment>
  <AttachmentContent>
    <AttachmentTitle>report.pdf</AttachmentTitle>
    <AttachmentDescription>1.2 MB</AttachmentDescription>
  </AttachmentContent>
</Attachment>`,
  },
  bubble: {
    line: "What someone says in a chat",
    jsx: `<Bubble>
  <BubbleContent>It ships on Friday.</BubbleContent>
</Bubble>`,
  },
  marker: {
    line: "A small note between other things",
    jsx: `<Marker>
  <MarkerContent>Today</MarkerContent>
</Marker>`,
  },
  message: {
    line: "A chat message and who wrote it",
    jsx: `<Message>
  <MessageContent>
    <MessageHeader>Ada</MessageHeader>
    <p className="px-3">It ships on Friday.</p>
  </MessageContent>
</Message>`,
  },
  resizable: {
    line: "Two sides with an edge to drag",
    jsx: `<div className="h-32 w-80">
  <ResizablePanelGroup className="rounded-lg border">
    <ResizablePanel>
      <div className="flex h-full items-center justify-center">List</div>
    </ResizablePanel>
    <ResizableHandle />
    <ResizablePanel>
      <div className="flex h-full items-center justify-center">Details</div>
    </ResizablePanel>
  </ResizablePanelGroup>
</div>`,
  },
  "scroll-area": {
    line: "Long content in a small space",
    jsx: `<ScrollArea className="h-28 w-56 rounded-lg border p-3">
  <p>Ada Lovelace</p>
  <p>Grace Hopper</p>
  <p>Katherine Johnson</p>
  <p>Margaret Hamilton</p>
  <p>Radia Perlman</p>
  <p>Barbara Liskov</p>
</ScrollArea>`,
  },
  select: {
    line: "One choice out of a list",
    opens: "defaultOpen",
    flags: OFF,
    jsx: `<Select defaultValue="Weekly">
  <SelectTrigger className="w-44">
    <SelectValue />
  </SelectTrigger>
  <SelectContent>
    <SelectItem value="Daily">Daily</SelectItem>
    <SelectItem value="Weekly">Weekly</SelectItem>
    <SelectItem value="Monthly">Monthly</SelectItem>
  </SelectContent>
</Select>`,
  },
  separator: {
    line: "A thin line between things",
    jsx: `<div className="w-64">
  <Separator />
</div>`,
  },
  sheet: {
    line: "A panel from the side",
    opens: "defaultOpen",
    jsx: `<Sheet>
  <SheetTrigger $button>Open settings</SheetTrigger>
  <SheetContent>
    <SheetHeader>
      <SheetTitle>Settings</SheetTitle>
      <SheetDescription>These are only for you.</SheetDescription>
    </SheetHeader>
  </SheetContent>
</Sheet>`,
  },
  skeleton: { line: "Holds a place while things load", jsx: `<Skeleton className="h-5 w-48" />` },
  slider: { line: "Picks a number by dragging", jsx: `<Slider defaultValue={[40]} className="w-64" />`, flags: OFF },
  spinner: { line: "Something is loading", jsx: `<Spinner />` },
  switch: { line: "Turns a setting on or off", jsx: `<Switch defaultChecked aria-label="Email me" />`, flags: OFF },
  table: {
    line: "Rows and columns",
    jsx: `<Table>
  <TableHeader>
    <TableRow>
      <TableHead>Customer</TableHead>
      <TableHead>Status</TableHead>
      <TableHead>Amount</TableHead>
    </TableRow>
  </TableHeader>
  <TableBody>
    <TableRow>
      <TableCell>Acme</TableCell>
      <TableCell>Paid</TableCell>
      <TableCell>$250</TableCell>
    </TableRow>
    <TableRow>
      <TableCell>Globex</TableCell>
      <TableCell>Due</TableCell>
      <TableCell>$120</TableCell>
    </TableRow>
  </TableBody>
</Table>`,
  },
  tabs: {
    line: "Views that take turns in one place",
    jsx: `<Tabs defaultValue="account" className="w-80">
  <TabsList>
    <TabsTrigger value="account">Account</TabsTrigger>
    <TabsTrigger value="billing">Billing</TabsTrigger>
  </TabsList>
  <TabsContent value="account">Your name and email.</TabsContent>
  <TabsContent value="billing">Your plan and invoices.</TabsContent>
</Tabs>`,
  },
  textarea: { line: "Several lines of text to fill in", jsx: `<Textarea placeholder="What happened?" aria-label="Message" className="w-72" />`, flags: OFF },
  toggle: { line: "A button that stays on", jsx: `<Toggle aria-label="Bold">Bold</Toggle>`, flags: OFF },
  "toggle-group": {
    line: "Buttons where one stays on",
    jsx: `<ToggleGroup $first>
  <ToggleGroupItem value="left">Left</ToggleGroupItem>
  <ToggleGroupItem value="center">Center</ToggleGroupItem>
  <ToggleGroupItem value="right">Right</ToggleGroupItem>
</ToggleGroup>`,
    flags: OFF,
  },
  tooltip: {
    line: "A hint while pointing at something",
    opens: "defaultOpen",
    jsx: `<TooltipProvider>
  <Tooltip>
    <TooltipTrigger $button>Export</TooltipTrigger>
    <TooltipContent>Saves a copy as a file</TooltipContent>
  </Tooltip>
</TooltipProvider>`,
  },
};

export interface PackageExamples {
  /** What new parts come from. */
  from: string;
  /** Stylesheets its parts need, once. */
  css?: string[];
  /** What goes round its parts, unless the project has it already: `tag` is looked for in the project. */
  around?: { tag: string; open: string; imports: string[] };
  parts: Readonly<Record<string, LibraryExample>>;
}

const SIZES = ["xs", "sm", "md", "lg", "xl"];

/** The libraries that come as a package, by their id in DESIGN_LIBRARIES. */
export const PACKAGE_EXAMPLES: Readonly<Record<string, PackageExamples>> = {
  mui: {
    from: "@mui/material",
    parts: {
      Accordion: {
        line: "A question that opens to show its answer",
        jsx: `<Accordion>
  <AccordionSummary>When will it arrive?</AccordionSummary>
  <AccordionDetails>In three to five days.</AccordionDetails>
</Accordion>`,
        flags: OFF,
      },
      Alert: {
        line: "A message that stays on the page",
        jsx: `<Alert severity="info">Your trial ends on Friday.</Alert>`,
        kinds: { severity: ["info", "success", "warning", "error"], variant: ["standard", "outlined", "filled"] },
      },
      Avatar: { line: "A person's picture or initials", jsx: `<Avatar>AL</Avatar>`, kinds: { variant: ["circular", "rounded", "square"] } },
      Button: {
        line: "Does something when it is pressed",
        jsx: `<Button variant="contained">Save changes</Button>`,
        kinds: { variant: ["contained", "outlined", "text"], color: ["primary", "secondary", "success", "error"], size: ["small", "medium", "large"] },
        flags: OFF,
      },
      Card: {
        line: "Holds one thing and what goes with it",
        jsx: `<Card sx={{ width: 300 }}>
  <CardContent>
    <Typography variant="h6">Monthly report</Typography>
    <Typography color="text.secondary">Ready to send to your team.</Typography>
  </CardContent>
  <CardActions>
    <Button size="small">Send report</Button>
  </CardActions>
</Card>`,
        kinds: { variant: ["elevation", "outlined"] },
      },
      Checkbox: { line: "Turns one choice on or off", jsx: `<Checkbox defaultChecked />`, flags: OFF },
      Chip: {
        line: "A small label, such as a status",
        jsx: `<Chip label="New" />`,
        kinds: { variant: ["filled", "outlined"], color: ["default", "primary", "success", "error"], size: ["small", "medium"] },
        flags: OFF,
      },
      LinearProgress: { line: "How far along something is", jsx: `<LinearProgress variant="determinate" value={60} sx={{ width: 240 }} />` },
      CircularProgress: { line: "Something is loading", jsx: `<CircularProgress />` },
      List: {
        line: "Rows to read or pick from",
        jsx: `<List sx={{ width: 260 }}>
  <ListItem>
    <ListItemText primary="Weekly summary" secondary="Sent every Monday" />
  </ListItem>
  <ListItem>
    <ListItemText primary="Product news" secondary="Sent once a month" />
  </ListItem>
</List>`,
      },
      Pagination: { line: "Goes through pages of results", jsx: `<Pagination count={5} />`, kinds: { variant: ["text", "outlined"] }, flags: OFF },
      Rating: { line: "Stars out of five", jsx: `<Rating defaultValue={4} />`, kinds: { size: ["small", "medium", "large"] }, flags: OFF },
      Slider: { line: "Picks a number by dragging", jsx: `<Slider defaultValue={40} sx={{ width: 240 }} />`, flags: OFF },
      Switch: { line: "Turns a setting on or off", jsx: `<Switch defaultChecked />`, flags: OFF },
      Table: {
        line: "Rows and columns",
        jsx: `<Table>
  <TableHead>
    <TableRow>
      <TableCell>Customer</TableCell>
      <TableCell>Amount</TableCell>
    </TableRow>
  </TableHead>
  <TableBody>
    <TableRow>
      <TableCell>Acme</TableCell>
      <TableCell>$250</TableCell>
    </TableRow>
  </TableBody>
</Table>`,
      },
      Tabs: {
        line: "Views that take turns in one place",
        jsx: `<Tabs value={0}>
  <Tab label="Account" />
  <Tab label="Billing" />
</Tabs>`,
      },
      TextField: {
        line: "Text to fill in",
        jsx: `<TextField label="Email" />`,
        kinds: { variant: ["outlined", "filled", "standard"], size: ["small", "medium"] },
        flags: [...OFF, "error"],
      },
      Tooltip: {
        line: "A hint while pointing at something",
        opens: "open",
        jsx: `<Tooltip title="Saves a copy as a file">
  <Button variant="outlined">Export</Button>
</Tooltip>`,
      },
    },
  },
  antd: {
    from: "antd",
    parts: {
      Alert: {
        line: "A message that stays on the page",
        jsx: `<Alert message="Your trial ends on Friday" showIcon />`,
        kinds: { type: ["info", "success", "warning", "error"] },
      },
      Avatar: { line: "A person's picture or initials", jsx: `<Avatar>AL</Avatar>`, kinds: { shape: ["circle", "square"] } },
      Breadcrumb: { line: "Where this page is", jsx: `<Breadcrumb items={[{ title: "Home" }, { title: "Settings" }]} />` },
      Button: {
        line: "Does something when it is pressed",
        jsx: `<Button type="primary">Save changes</Button>`,
        kinds: { type: ["primary", "default", "dashed", "text", "link"], size: ["small", "middle", "large"] },
        flags: [...OFF, "danger", "loading"],
      },
      Card: {
        line: "Holds one thing and what goes with it",
        jsx: `<Card title="Monthly report" style={{ width: 300 }}>
  Sales went up 12% since October.
</Card>`,
      },
      Checkbox: { line: "Turns one choice on or off", jsx: `<Checkbox defaultChecked>Send me updates</Checkbox>`, flags: OFF },
      Collapse: {
        line: "Questions that open to show their answer",
        jsx: `<Collapse style={{ width: 300 }} items={[{ key: "1", label: "When will it arrive?", children: "In three to five days." }]} />`,
      },
      DatePicker: { line: "Picks a day", jsx: `<DatePicker />`, flags: OFF },
      Input: { line: "One line of text to fill in", jsx: `<Input placeholder="you@example.com" style={{ width: 240 }} />`, flags: OFF },
      Pagination: { line: "Goes through pages of results", jsx: `<Pagination defaultCurrent={1} total={50} />`, flags: OFF },
      Progress: { line: "How far along something is", jsx: `<Progress percent={60} style={{ width: 240 }} />` },
      Select: {
        line: "One choice out of a list",
        opens: "defaultOpen",
        jsx: `<Select defaultValue="Weekly" style={{ width: 160 }} options={[{ value: "Daily" }, { value: "Weekly" }, { value: "Monthly" }]} />`,
        flags: OFF,
      },
      Slider: { line: "Picks a number by dragging", jsx: `<Slider defaultValue={40} style={{ width: 240 }} />`, flags: OFF },
      Spin: { line: "Something is loading", jsx: `<Spin />` },
      Switch: { line: "Turns a setting on or off", jsx: `<Switch defaultChecked />`, flags: OFF },
      Table: {
        line: "Rows and columns",
        jsx: `<Table
  pagination={false}
  columns={[
    { title: "Customer", dataIndex: "customer" },
    { title: "Amount", dataIndex: "amount" },
  ]}
  dataSource={[
    { key: "1", customer: "Acme", amount: "$250" },
    { key: "2", customer: "Globex", amount: "$120" },
  ]}
/>`,
      },
      Tabs: {
        line: "Views that take turns in one place",
        jsx: `<Tabs
  items={[
    { key: "account", label: "Account", children: "Your name and email." },
    { key: "billing", label: "Billing", children: "Your plan and invoices." },
  ]}
/>`,
      },
      Tag: { line: "A small label, such as a status", jsx: `<Tag>New</Tag>`, kinds: { color: ["default", "success", "warning", "error"] } },
      Tooltip: {
        line: "A hint while pointing at something",
        opens: "defaultOpen",
        jsx: `<Tooltip title="Saves a copy as a file">
  <Button>Export</Button>
</Tooltip>`,
      },
    },
  },
  mantine: {
    from: "@mantine/core",
    css: ["@mantine/core/styles.css"],
    around: { tag: "MantineProvider", open: "<MantineProvider>", imports: ["MantineProvider"] },
    parts: {
      Accordion: {
        line: "Questions that open to show their answer",
        jsx: `<Accordion defaultValue="shipping" w={300}>
  <Accordion.Item value="shipping">
    <Accordion.Control>When will it arrive?</Accordion.Control>
    <Accordion.Panel>In three to five days.</Accordion.Panel>
  </Accordion.Item>
</Accordion>`,
      },
      Alert: {
        line: "A message that stays on the page",
        jsx: `<Alert title="Your trial ends on Friday">Add a card to keep your projects.</Alert>`,
        kinds: { variant: ["light", "filled", "outline"] },
      },
      Avatar: { line: "A person's picture or initials", jsx: `<Avatar>AL</Avatar>`, kinds: { size: SIZES } },
      Badge: { line: "A small label, such as a status", jsx: `<Badge>New</Badge>`, kinds: { variant: ["filled", "light", "outline", "dot"], size: SIZES } },
      Button: {
        line: "Does something when it is pressed",
        jsx: `<Button>Save changes</Button>`,
        kinds: { variant: ["filled", "light", "outline", "subtle"], size: SIZES },
        size: "sm",
        flags: [...OFF, "loading"],
      },
      Card: {
        line: "Holds one thing and what goes with it",
        jsx: `<Card withBorder w={300}>
  <Text fw={600}>Monthly report</Text>
  <Text c="dimmed" size="sm">
    Ready to send to your team.
  </Text>
</Card>`,
      },
      Checkbox: { line: "Turns one choice on or off", jsx: `<Checkbox defaultChecked label="Send me updates" />`, flags: OFF },
      Loader: { line: "Something is loading", jsx: `<Loader />`, kinds: { type: ["oval", "bars", "dots"], size: SIZES } },
      Menu: {
        line: "More to do, behind one button",
        opens: "defaultOpened",
        jsx: `<Menu>
  <Menu.Target>
    <Button variant="default">More</Button>
  </Menu.Target>
  <Menu.Dropdown>
    <Menu.Item>Rename</Menu.Item>
    <Menu.Item>Delete</Menu.Item>
  </Menu.Dropdown>
</Menu>`,
      },
      Pagination: { line: "Goes through pages of results", jsx: `<Pagination total={5} />`, flags: OFF },
      Progress: { line: "How far along something is", jsx: `<Progress value={60} w={240} />`, kinds: { size: SIZES } },
      SegmentedControl: {
        line: "One choice out of a few",
        jsx: `<SegmentedControl data={["Day", "Week", "Month"]} />`,
        kinds: { size: SIZES },
        size: "sm",
        flags: OFF,
      },
      Select: {
        line: "One choice out of a list",
        jsx: `<Select label="Send it" defaultValue="Weekly" data={["Daily", "Weekly", "Monthly"]} />`,
        flags: OFF,
      },
      Slider: { line: "Picks a number by dragging", jsx: `<Slider defaultValue={40} w={240} />`, flags: OFF },
      Switch: { line: "Turns a setting on or off", jsx: `<Switch defaultChecked label="Email me" />`, flags: OFF },
      Table: {
        line: "Rows and columns",
        jsx: `<Table data={{ head: ["Customer", "Amount"], body: [["Acme", "$250"], ["Globex", "$120"]] }} />`,
        flags: ["striped", "withTableBorder"],
      },
      Tabs: {
        line: "Views that take turns in one place",
        jsx: `<Tabs defaultValue="account" w={300}>
  <Tabs.List>
    <Tabs.Tab value="account">Account</Tabs.Tab>
    <Tabs.Tab value="billing">Billing</Tabs.Tab>
  </Tabs.List>
  <Tabs.Panel value="account">Your name and email.</Tabs.Panel>
  <Tabs.Panel value="billing">Your plan and invoices.</Tabs.Panel>
</Tabs>`,
        kinds: { variant: ["default", "outline", "pills"] },
      },
      TextInput: { line: "One line of text to fill in", jsx: `<TextInput label="Email" placeholder="you@example.com" />`, flags: OFF },
    },
  },
  chakra: {
    from: "@chakra-ui/react",
    around: {
      tag: "ChakraProvider",
      open: "<ChakraProvider value={defaultSystem}>",
      imports: ["ChakraProvider", "defaultSystem"],
    },
    parts: {
      Alert: {
        line: "A message that stays on the page",
        jsx: `<Alert.Root status="info">
  <Alert.Indicator />
  <Alert.Title>Your trial ends on Friday</Alert.Title>
</Alert.Root>`,
      },
      Avatar: {
        line: "A person's picture or initials",
        jsx: `<Avatar.Root>
  <Avatar.Fallback name="Ada Lovelace" />
</Avatar.Root>`,
      },
      Badge: { line: "A small label, such as a status", jsx: `<Badge>New</Badge>`, kinds: { variant: ["subtle", "solid", "outline", "surface"] } },
      Button: {
        line: "Does something when it is pressed",
        jsx: `<Button>Save changes</Button>`,
        kinds: { variant: ["solid", "subtle", "outline", "ghost"], size: SIZES },
        flags: [...OFF, "loading"],
      },
      Card: {
        line: "Holds one thing and what goes with it",
        jsx: `<Card.Root width="300px">
  <Card.Header>
    <Card.Title>Monthly report</Card.Title>
  </Card.Header>
  <Card.Body>Ready to send to your team.</Card.Body>
</Card.Root>`,
      },
      Checkbox: {
        line: "Turns one choice on or off",
        jsx: `<Checkbox.Root defaultChecked>
  <Checkbox.HiddenInput />
  <Checkbox.Control />
  <Checkbox.Label>Send me updates</Checkbox.Label>
</Checkbox.Root>`,
      },
      Input: {
        line: "One line of text to fill in",
        jsx: `<Input placeholder="you@example.com" />`,
        kinds: { variant: ["outline", "subtle", "flushed"] },
        flags: OFF,
      },
      Progress: {
        line: "How far along something is",
        jsx: `<Progress.Root value={60} width="240px">
  <Progress.Track>
    <Progress.Range />
  </Progress.Track>
</Progress.Root>`,
      },
      Spinner: { line: "Something is loading", jsx: `<Spinner />`, kinds: { size: SIZES } },
      Switch: {
        line: "Turns a setting on or off",
        jsx: `<Switch.Root defaultChecked>
  <Switch.HiddenInput />
  <Switch.Control />
  <Switch.Label>Email me</Switch.Label>
</Switch.Root>`,
      },
      Tabs: {
        line: "Views that take turns in one place",
        jsx: `<Tabs.Root defaultValue="account">
  <Tabs.List>
    <Tabs.Trigger value="account">Account</Tabs.Trigger>
    <Tabs.Trigger value="billing">Billing</Tabs.Trigger>
  </Tabs.List>
  <Tabs.Content value="account">Your name and email.</Tabs.Content>
  <Tabs.Content value="billing">Your plan and invoices.</Tabs.Content>
</Tabs.Root>`,
      },
      Table: {
        line: "Rows and columns",
        jsx: `<Table.Root>
  <Table.Header>
    <Table.Row>
      <Table.ColumnHeader>Customer</Table.ColumnHeader>
      <Table.ColumnHeader>Amount</Table.ColumnHeader>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    <Table.Row>
      <Table.Cell>Acme</Table.Cell>
      <Table.Cell>$250</Table.Cell>
    </Table.Row>
  </Table.Body>
</Table.Root>`,
      },
    },
  },
  radix: {
    from: "@radix-ui/themes",
    css: ["@radix-ui/themes/styles.css"],
    around: { tag: "Theme", open: "<Theme hasBackground={false} style={{ minHeight: 0 }}>", imports: ["Theme"] },
    parts: {
      Avatar: { line: "A person's picture or initials", jsx: `<Avatar fallback="AL" />`, kinds: { variant: ["soft", "solid"] } },
      Badge: { line: "A small label, such as a status", jsx: `<Badge>New</Badge>`, kinds: { variant: ["soft", "solid", "surface", "outline"] } },
      Button: {
        line: "Does something when it is pressed",
        jsx: `<Button>Save changes</Button>`,
        kinds: { variant: ["solid", "soft", "surface", "outline", "ghost"], size: ["1", "2", "3", "4"] },
        flags: [...OFF, "loading"],
      },
      Callout: {
        line: "A message that stays on the page",
        jsx: `<Callout.Root>
  <Callout.Text>Your trial ends on Friday.</Callout.Text>
</Callout.Root>`,
      },
      Card: {
        line: "Holds one thing and what goes with it",
        jsx: `<Card style={{ width: 300 }}>
  <Text as="div" weight="bold">
    Monthly report
  </Text>
  <Text as="div" color="gray">
    Ready to send to your team.
  </Text>
</Card>`,
      },
      Checkbox: { line: "Turns one choice on or off", jsx: `<Checkbox defaultChecked />`, flags: OFF },
      Dialog: {
        line: "A window over the page",
        jsx: `<Dialog.Root>
  <Dialog.Trigger>
    <Button>Edit profile</Button>
  </Dialog.Trigger>
  <Dialog.Content maxWidth="400px">
    <Dialog.Title>Edit profile</Dialog.Title>
    <Dialog.Description>Your team sees this name.</Dialog.Description>
  </Dialog.Content>
</Dialog.Root>`,
      },
      Progress: {
        line: "How far along something is",
        jsx: `<div style={{ width: 240 }}>
  <Progress value={60} />
</div>`,
      },
      Select: {
        line: "One choice out of a list",
        jsx: `<Select.Root defaultValue="weekly">
  <Select.Trigger />
  <Select.Content>
    <Select.Item value="daily">Daily</Select.Item>
    <Select.Item value="weekly">Weekly</Select.Item>
  </Select.Content>
</Select.Root>`,
      },
      Slider: {
        line: "Picks a number by dragging",
        jsx: `<div style={{ width: 240 }}>
  <Slider defaultValue={[40]} />
</div>`,
        flags: OFF,
      },
      Spinner: { line: "Something is loading", jsx: `<Spinner />` },
      Switch: { line: "Turns a setting on or off", jsx: `<Switch defaultChecked />`, flags: OFF },
      Table: {
        line: "Rows and columns",
        jsx: `<Table.Root>
  <Table.Header>
    <Table.Row>
      <Table.ColumnHeaderCell>Customer</Table.ColumnHeaderCell>
      <Table.ColumnHeaderCell>Amount</Table.ColumnHeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    <Table.Row>
      <Table.Cell>Acme</Table.Cell>
      <Table.Cell>$250</Table.Cell>
    </Table.Row>
  </Table.Body>
</Table.Root>`,
      },
      Tabs: {
        line: "Views that take turns in one place",
        jsx: `<Tabs.Root defaultValue="account">
  <Tabs.List>
    <Tabs.Trigger value="account">Account</Tabs.Trigger>
    <Tabs.Trigger value="billing">Billing</Tabs.Trigger>
  </Tabs.List>
  <Tabs.Content value="account">Your name and email.</Tabs.Content>
  <Tabs.Content value="billing">Your plan and invoices.</Tabs.Content>
</Tabs.Root>`,
      },
    },
  },
};
