frappe.provide("frappe.views");

frappe.views.KanbanView = class KanbanView extends frappe.views.ListView {
    static no_sidebar = true;

    static load_last_view() {
        const route = frappe.get_route();
        if (route.length === 3) {
            const doctype = route[1];
            const user_settings = frappe.get_user_settings(doctype)["Kanban"] || {};
            if (!user_settings.last_kanban_board) {
                return new frappe.views.KanbanView({ doctype: doctype });
            }

            route.push(user_settings.last_kanban_board);
            frappe.set_route(route);
            return true;
        }
        return false;
    }

    get view_name() {
        return "Kanban";
    }

    show() {
        frappe.views.KanbanView.get_kanbans(this.doctype).then((kanbans) => {
            if (!kanbans.length) {
                return frappe.views.KanbanView.show_kanban_dialog(this.doctype, true);
            } else if (kanbans.length && frappe.get_route().length !== 4) {
                // Try to use the last board the user used, else default to the first available board
                const last_board = frappe.get_user_settings(this.doctype)["Kanban"]
                    ?.last_kanban_board;
                if (last_board && kanbans.includes(last_board)) {
                    frappe.set_route("List", this.doctype, "Kanban", last_board);
                    return;
                } else {
                    const first_board = kanbans[0];
                    frappe.set_route("List", this.doctype, "Kanban", first_board.name);
                    return;
                }
            } else {
                this.kanbans = kanbans;

                return frappe.run_serially([
                    () => this.show_skeleton(),
                    () => this.fetch_meta(),
                    () => this.hide_skeleton(),
                    () => this.check_permissions(),
                    () => this.init(),
                    () => this.before_refresh(),
                    () => this.refresh(),
                ]);
            }
        });
    }

    init() {
        return super.init().then(() => {
            let menu_length = this.page.menu.find(".dropdown-item").length;
            if (menu_length === 1) {
                // Only 'Refresh' (hidden) is present (always), dropdown is visibly empty
                this.page.hide_menu();
            }
        });
    }

    setup_defaults() {
        return super.setup_defaults().then(() => {
            let get_board_name = () => {
                return this.kanbans.length && this.kanbans[0].name;
            };

            this.board_name = frappe.get_route()[3] || get_board_name() || null;
            this.page_title = __(this.board_name);
            this.card_meta = this.get_card_meta();
            this.page_length = 0;

            return frappe.run_serially([
                () => this.set_board_perms_and_push_menu_items(),
                () => this.get_board(),
            ]);
        });
    }

    set_board_perms_and_push_menu_items() {
        // needs server-side call as client-side document instance is absent before kanban render
        return frappe.call({
            method: "frappe.client.get_doc_permissions",
            args: {
                doctype: "Kanban Board",
                docname: this.board_name,
            },
            callback: (result) => {
                this.board_perms = result.message.permissions || {};
                this.push_menu_items();
            },
        });
    }

    push_menu_items() {
        if (this.board_perms.write) {
            this.menu_items.push({
                label: __("Save filters"),
                action: () => {
                    this.save_kanban_board_filters();
                },
            });
        }

        if (this.board_perms.delete) {
            this.menu_items.push({
                label: __("Delete Kanban Board"),
                action: () => {
                    frappe.confirm(__("Are you sure you want to proceed?"), () => {
                        frappe.db.delete_doc("Kanban Board", this.board_name).then(() => {
                            frappe.show_alert(`Kanban Board ${this.board_name} deleted.`);
                            frappe.set_route("List", this.doctype, "List");
                        });
                    });
                },
            });
        }
    }

    setup_paging_area() {
        // pass
    }

    set_result_height() {
        // pass
    }

    toggle_result_area() {
        this.$result.toggle(this.data.length > 0);
    }

    get_board() {
        return frappe.db.get_doc("Kanban Board", this.board_name).then((board) => {
            this.board = board;
            this.board.filters_array = JSON.parse(this.board.filters || "[]");
            this.board.fields = JSON.parse(this.board.fields || "[]");
            this.filters = this.board.filters_array;
        });
    }

    setup_page() {
        super.setup_page();
        this.hide_page_form = true;
        this.hide_card_layout = true;
        this.hide_sort_selector = false;
    }

    after_render(){
        this.hide_sort_selector = false;
    }

    setup_view() {
        if (this.board.columns.filter((col) => col.status !== "Archived").length > 5) {
            this.page.container.addClass("full-width");
        }
        this.setup_realtime_updates();
        this.setup_like();
    }

    set_fields() {
        super.set_fields();
        this._add_field(this.card_meta.title_field);
    }

    before_render() {
        frappe.model.user_settings.save(this.doctype, "last_view", this.view_name);
        this.save_view_user_settings({
            last_kanban_board: this.board_name,
            sort_by: this.sort_selector && this.sort_selector.sort_by,
			sort_order: this.sort_selector && this.sort_selector.sort_order,
        });
    }

    render_list() {}

    on_filter_change() {
        if (!this.board_perms.write) return; // avoid misleading ux

        if (JSON.stringify(this.board.filters_array) !== JSON.stringify(this.filter_area.get())) {
            this.page.set_indicator(__("Not Saved"), "orange");
        } else {
            this.page.clear_indicator();
        }
    }

    save_kanban_board_filters() {
        const filters = this.filter_area.get();

        frappe.db.set_value("Kanban Board", this.board_name, "filters", filters).then((r) => {
            if (r.exc) {
                frappe.show_alert({
                    indicator: "red",
                    message: __("There was an error saving filters"),
                });
                return;
            }
            frappe.show_alert({
                indicator: "green",
                message: __("Filters saved"),
            });

            this.board.filters_array = filters;
            this.on_filter_change();
        });
    }

    get_fields() {
        this.fields.push([this.board.field_name, this.board.reference_doctype]);
        return super.get_fields();
    }

    render() {
        const board_name = this.board_name;
        if (!this.kanban) {
            this.kanban = new frappe.views.KanbanBoard({
                doctype: this.doctype,
                board: this.board,
                board_name: board_name,
                cards: this.data,
                card_meta: this.card_meta,
                wrapper: this.$result,
                cur_list: this,
                user_settings: this.view_user_settings,
            });
        } else if (board_name === this.kanban.board_name) {
            this.$result.empty();
            this.kanban.update(this.data);
        }
    }

    get_card_meta() {
        var meta = frappe.get_meta(this.doctype);
        // preserve route options erased by new doc
        let route_options = { ...frappe.route_options };
        var doc = frappe.model.get_new_doc(this.doctype);
        frappe.route_options = route_options;
        var title_field = null;
        var quick_entry = false;

        if (this.meta.title_field) {
            title_field = frappe.meta.get_field(this.doctype, this.meta.title_field);
        }

        this.meta.fields.forEach((df) => {
            const is_valid_field =
                ["Data", "Text", "Small Text", "Text Editor"].includes(df.fieldtype) && !df.hidden;

            if (is_valid_field && !title_field) {
                // can be mapped to textarea
                title_field = df;
            }
        });

        // quick entry
        var mandatory = meta.fields.filter((df) => df.reqd && !doc[df.fieldname]);

        if (
            mandatory.some((df) => frappe.model.table_fields.includes(df.fieldtype)) ||
            mandatory.length > 1
        ) {
            quick_entry = true;
        }

        if (!title_field) {
            title_field = frappe.meta.get_field(this.doctype, "name");
        }

        return {
            quick_entry: quick_entry,
            title_field: title_field,
        };
    }

    get_view_settings() {
        return {
            label: __("Kanban Settings", null, "Button in kanban view menu"),
            action: () => this.show_kanban_settings(),
            standard: true,
        };
    }

    show_kanban_settings() {
        frappe.model.with_doctype(this.doctype, () => {
            new KanbanSettings({
                kanbanview: this,
                doctype: this.doctype,
                settings: this.board,
                meta: frappe.get_meta(this.doctype),
            });
        });
    }

    get required_libs() {
        return "kanban_board.bundle.js";
    }
};

frappe.views.KanbanView.get_kanbans = function (doctype) {
    let kanbans = [];

    return get_kanban_boards().then((kanban_boards) => {
        if (kanban_boards) {
            kanban_boards.forEach((board) => {
                let route = `/app/${frappe.router.slug(board.reference_doctype)}/view/kanban/${
                    board.name
                }`;
                kanbans.push({ name: board.name, route: route });
            });
        }

        return kanbans;
    });

    function get_kanban_boards() {
        return frappe
            .call("frappe.desk.doctype.kanban_board.kanban_board.get_kanban_boards", { doctype })
            .then((r) => r.message);
    }
};

frappe.views.KanbanView.show_kanban_dialog = function (doctype) {
    let dialog = new_kanban_dialog();
    dialog.show();

    function make_kanban_board(board_name, field_name, project) {
        return frappe.call({
            method: "frappe.desk.doctype.kanban_board.kanban_board.quick_kanban_board",
            args: {
                doctype,
                board_name,
                field_name,
                project,
            },
            callback: function (r) {
                var kb = r.message;
                if (kb.filters) {
                    frappe.provide("frappe.kanban_filters");
                    frappe.kanban_filters[kb.kanban_board_name] = kb.filters;
                }
                frappe.set_route("List", doctype, "Kanban", kb.kanban_board_name);
            },
        });
    }

    function new_kanban_dialog() {
        /* Kanban dialog can show either "Save" or "Customize Form" option depending if any Select fields exist in the DocType for Kanban creation
         */

        const select_fields = frappe.get_meta(doctype).fields.filter((df) => {
            return df.fieldtype === "Select" && df.fieldname !== "kanban_column";
        });
        const dialog_fields = get_fields_for_dialog(select_fields);
        const to_save = select_fields.length > 0;
        const primary_action_label = to_save ? __("Save") : __("Customize Form");
        const dialog_title = to_save ? __("New Kanban Board") : __("No Select Field Found");

        let primary_action = () => {
            if (to_save) {
                const values = dialog.get_values();
                make_kanban_board(values.board_name, values.field_name, values.project).then(
                    () => dialog.hide(),
                    (err) => frappe.msgprint(err)
                );
            } else {
                frappe.set_route("Form", "Customize Form", { doc_type: doctype });
            }
        };

        return new frappe.ui.Dialog({
            title: dialog_title,
            fields: dialog_fields,
            primary_action_label,
            primary_action,
        });
    }

    

    function get_fields_for_dialog(select_fields) {
        if (!select_fields.length) {
            return [
                {
                    fieldtype: "HTML",
                    options: `
                    <div>
                        <p class="text-medium">
                        ${__(
                            'No fields found that can be used as a Kanban Column. Use the Customize Form to add a Custom Field of type "Select".'
                        )}
                        </p>
                    </div>
                `,
                },
            ];
        }

        let fields = [
            {
                fieldtype: "Data",
                fieldname: "board_name",
                label: __("Kanban Board Name"),
                reqd: 1,
                description: ["Note", "ToDo"].includes(doctype)
                    ? __("This Kanban Board will be private")
                    : "",
            },
            {
                fieldtype: "Select",
                fieldname: "field_name",
                label: __("Columns based on"),
                options: select_fields.map((df) => ({ label: df.label, value: df.fieldname })),
                default: select_fields[0],
                reqd: 1,
            },
        ];

        if (doctype === "Task") {
            fields.push({
                fieldtype: "Link",
                fieldname: "project",
                label: __("Project"),
                options: "Project",
            });
        }

        return fields;
    }
};


class KanbanSettings {
	constructor({ kanbanview, doctype, meta, settings }) {
		if (!doctype) {
			frappe.throw(__("DocType required"));
		}

		this.kanbanview = kanbanview;
		this.doctype = doctype;
		this.meta = meta;
		this.settings = settings;
		this.dialog = null;
		this.fields = this.settings && this.settings.fields;

		frappe.model.with_doctype("List View Settings", () => {
			this.make();
			this.get_fields();
			this.setup_fields();
			this.setup_remove_fields();
			this.add_new_fields();
			this.show_dialog();
		});
	}

	make() {
		this.dialog = new frappe.ui.Dialog({
			title: __("{0} Settings", [__(this.doctype)]),
			fields: [
				{
					fieldname: "show_labels",
					label: __("Show Labels"),
					fieldtype: "Check",
				},
				{
					fieldname: "fields_html",
					fieldtype: "HTML",
				},
				{
					fieldname: "fields",
					fieldtype: "Code",
					hidden: 1,
				},
			],
		});
		this.dialog.set_values(this.settings);
		this.dialog.set_primary_action(__("Save"), () => {
			frappe.show_alert({
				message: __("Saving"),
				indicator: "green",
			});

			frappe.call({
				method: "frappe.desk.doctype.kanban_board.kanban_board.save_settings",
				args: {
					board_name: this.settings.name,
					settings: this.dialog.get_values(),
				},
				callback: (r) => {
					this.kanbanview.board = r.message;
					this.kanbanview.render();
					this.dialog.hide();
				},
			});
		});
	}

	refresh() {
		this.setup_fields();
		this.add_new_fields();
		this.setup_remove_fields();
	}

	show_dialog() {
		if (!this.settings.fields) {
			this.update_fields();
		}

		this.dialog.show();
	}

	setup_fields() {
		const fields_html = this.dialog.get_field("fields_html");
		const wrapper = fields_html.$wrapper[0];
		let fields = "";

		for (let fieldname of this.fields) {
			let field = this.get_docfield(fieldname);

			fields += `
				<div class="control-input flex align-center form-control fields_order sortable"
					style="display: block; margin-bottom: 5px;"
					data-fieldname="${field.fieldname}"
					data-label="${field.label}"
					data-type="${field.type}">

					<div class="row">
						<div class="col-md-1">
							${frappe.utils.icon("drag", "xs", "", "", "sortable-handle")}
						</div>
						<div class="col-md-10" style="padding-left:0px;">
							${__(field.label, null, field.parent)}
						</div>
						<div class="col-md-1">
							<a class="text-muted remove-field" data-fieldname="${field.fieldname}">
								${frappe.utils.icon("delete", "xs")}
							</a>
						</div>
					</div>
				</div>`;
		}

		fields_html.html(`
			<div class="form-group">
				<div class="clearfix">
					<label class="control-label" style="padding-right: 0px;">${__("Fields")}</label>
				</div>
				<div class="control-input-wrapper">
				${fields}
				</div>
				<p class="help-box small text-muted">
					<a class="add-new-fields text-muted">
						${__("+ Add / Remove Fields")}
					</a>
				</p>
			</div>
		`);

		new Sortable(wrapper.getElementsByClassName("control-input-wrapper")[0], {
			handle: ".sortable-handle",
			draggable: ".sortable",
			onUpdate: (params) => {
				this.fields.splice(params.newIndex, 0, this.fields.splice(params.oldIndex, 1)[0]);
				this.dialog.set_value("fields", JSON.stringify(this.fields));
				this.refresh();
			},
		});
	}

	add_new_fields() {
		let add_new_fields =
			this.get_dialog_fields_wrapper().getElementsByClassName("add-new-fields")[0];
		add_new_fields.onclick = () => this.show_column_selector();
	}

	setup_remove_fields() {
		let remove_fields =
			this.get_dialog_fields_wrapper().getElementsByClassName("remove-field");

		for (let idx = 0; idx < remove_fields.length; idx++) {
			remove_fields.item(idx).onclick = () =>
				this.remove_fields(remove_fields.item(idx).getAttribute("data-fieldname"));
		}
	}

	get_dialog_fields_wrapper() {
		return this.dialog.get_field("fields_html").$wrapper[0];
	}

	remove_fields(fieldname) {
		this.fields = this.fields.filter((field) => field !== fieldname);
		this.dialog.set_value("fields", JSON.stringify(this.fields));
		this.refresh();
	}

	update_fields() {
		const wrapper = this.dialog.get_field("fields_html").$wrapper[0];
		let fields_order = wrapper.getElementsByClassName("fields_order");
		this.fields = [];

		for (let idx = 0; idx < fields_order.length; idx++) {
			this.fields.push(fields_order.item(idx).getAttribute("data-fieldname"));
		}

		this.dialog.set_value("fields", JSON.stringify(this.fields));
	}

	show_column_selector() {
		let dialog = new frappe.ui.Dialog({
			title: __("{0} Fields", [__(this.doctype)]),
			fields: [
				{
					label: __("Select Fields"),
					fieldtype: "MultiCheck",
					fieldname: "fields",
					options: this.get_multiselect_fields(),
					columns: 2,
				},
			],
		});
		dialog.set_primary_action(__("Save"), () => {
			this.fields = dialog.get_values().fields || [];
			this.dialog.set_value("fields", JSON.stringify(this.fields));
			this.refresh();
			dialog.hide();
		});
		dialog.show();
	}

	get_fields() {
		this.fields = this.settings.fields;
		this.fields.uniqBy((f) => f.fieldname);
	}

	get_docfield(field_name) {
		return (
			frappe.meta.get_docfield(this.doctype, field_name) ||
			frappe.model.get_std_field(field_name)
		);
	}

	get_multiselect_fields() {
		const ignore_fields = [
			"idx",
			"lft",
			"rgt",
			"old_parent",
			"_user_tags",
			"_liked_by",
			"_comments",
			"_assign",
			this.meta.title_field || "name",
		];

		const ignore_fieldtypes = [
			"Attach Image",
			"Text Editor",
			"HTML Editor",
			"Code",
			"Color",
			...frappe.model.no_value_type,
		];

		return frappe.model.std_fields
			.concat(this.kanbanview.get_fields_in_list_view())
			.filter(
				(field) =>
					!ignore_fields.includes(field.fieldname) &&
					!ignore_fieldtypes.includes(field.fieldtype)
			)
			.map((field) => {
				return {
					label: __(field.label, null, field.parent),
					value: field.fieldname,
					checked: this.fields.includes(field.fieldname),
				};
			});
	}
}
