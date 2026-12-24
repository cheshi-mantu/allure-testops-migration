@feature_tag1 @feature_tag2
  @feature_tag3
Feature: Tag syntax
  Tags may stand on several lines, may be joined without a space, may contain "#" and
  may be followed by a comment. Tags cannot stand above a background or a step.

  Background:
    Given a step of the background

@scenario_tag1 @scenario_tag2
  @scenario_tag3
Scenario: Tags on several lines
    Given a step

  @comment_tag #a comment after a tag
  Scenario: A comment after a tag
    Given a step

  @hash_in#tag #a comment
  Scenario: A hash inside a tag
    Given a step

  @joined_tag1@joined_tag2
  Scenario: Joined tags
    Given the @ in a step is not a tag

  @duplicate @duplicate @feature_tag1
  Scenario: The same tag twice and a tag the feature already has
    Given a step

  @Upper @upper @UPPER
  Scenario: Tags that differ only in case
    Given a step

  @με_ελληνικά @emoji😀 @dots.and-dashes_and:colons=equals
  Scenario: Tags with other characters
    Given a step

  @outline_tag
  Scenario Outline: Tags on examples are added to the tags of the outline
    Given the <what>

    @ex_tag1 @ex_tag2
    Examples: first
      | what |
      | foo  |

    @ex_tag3
    Examples: second
      | what |
      | bar  |

  @rule_tag
  Rule: A tagged rule

    @rule_scenario_tag
    Scenario: Feature, rule and scenario tags
      Given a step
