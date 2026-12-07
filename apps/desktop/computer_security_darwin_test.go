//go:build darwin

package main

import (
	"context"
	"errors"
	"slices"
	"testing"
)

func TestComputerSecureFieldsAreOmittedAndHighRiskActionsAreClassified(t *testing.T) {
	tree := &cliNode{
		Role:          "AXWindow",
		ChildrenCount: 2,
		Children: []cliNode{
			{
				Role:          "AXSecureTextField",
				Name:          "Password",
				Value:         []byte(`"secret"`),
				RefID:         "@risk1:e1",
				Children:      []cliNode{{Role: "AXStaticText", Name: "hidden"}},
				ChildrenCount: 1,
			},
			{Role: "AXButton", Name: "Delete account", RefID: "@risk1:e2"},
		},
	}
	projection, err := flattenSnapshot(tree, "risk1")
	if err != nil {
		t.Fatal(err)
	}
	if _, found := projection.refs["@risk1:e1"]; found {
		t.Fatal("secure field retained an actionable ref")
	}
	if !projection.truncated || !projection.actionableIncomplete {
		t.Fatal("omitted secure content was not represented as incomplete")
	}
	if slices.ContainsFunc(projection.elements, func(element computerElement) bool {
		return element.Name == "Password" || element.Name == "hidden" ||
			secureComputerRole(element.Role)
	}) {
		t.Fatal("secure field content crossed the observation boundary")
	}
	if computerElementActionRisk(computerElement{Role: "AXButton", Name: "Delete account"}) != "high" ||
		computerElementActionRisk(computerElement{Role: "AXButton", Name: "保存"}) != "" ||
		computerElementActionRisk(computerElement{Role: "AXButton", Name: "购买"}) != "high" {
		t.Fatal("high-risk action classification is incomplete")
	}

	driver := &computerDriver{latest: &computerObservation{
		ID:         "11111111111111111111111111111111",
		SnapshotID: "risk1",
		Actable:    true,
		Elements: []computerElement{{
			Role: "AXSecureTextField", Ref: "@risk1:e1",
		}},
		refs: map[string]struct{}{"@risk1:e1": {}},
	}}
	_, err = driver.Act(context.Background(), computerAction{
		ObservationID: driver.latest.ID,
		Kind:          computerActionType,
		Ref:           "@risk1:e1",
		Text:          "must not be typed",
		TimeoutMS:     m1bComputerDefaultTimeout,
	})
	var driverError *computerDriverError
	if !errors.As(err, &driverError) || driverError.Code != computerErrorAccessDenied {
		t.Fatalf("secure field accepted text input: %v", err)
	}
}
